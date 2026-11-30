"""Scholarly metadata and citation providers."""

from __future__ import annotations

import os
import re
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from threading import Lock
from urllib.parse import quote

import httpx

from .bibliography import (
    abstract_from_inverted,
    deduplicate,
    doi_url,
    identifiers,
    merge_papers,
    normalize_crossref,
    normalize_doi,
    normalize_openalex,
    normalize_openalex_id,
    normalize_s2,
    paper_key,
    paper_record,
    same_paper,
    unique,
)

__all__ = ["Provider", "abstract_from_inverted", "normalize_doi", "normalize_openalex", "normalize_s2", "paper_key"]

OPENALEX = "https://api.openalex.org/works"
CROSSREF = "https://api.crossref.org/works"
S2 = "https://api.semanticscholar.org/graph/v1/paper"
S2_RECOMMENDATIONS = "https://api.semanticscholar.org/recommendations/v1/papers/forpaper"
OPENCITATIONS = "https://api.opencitations.net/index/v2"
S2_FIELDS = "title,authors,year,venue,abstract,citationCount,referenceCount,externalIds,url,openAccessPdf,isOpenAccess"
HOST_LABELS = {
    "api.openalex.org": "OpenAlex",
    "api.crossref.org": "Crossref",
    "api.semanticscholar.org": "Semantic Scholar",
    "api.opencitations.net": "OpenCitations",
}


def retry_delay(value: str | None, attempt: int) -> float:
    if value:
        try:
            return max(0, float(value))
        except ValueError:
            try:
                return max(0, (parsedate_to_datetime(value) - datetime.now(UTC)).total_seconds())
            except (ValueError, TypeError):
                pass
    return 0.25 * 2**attempt


def size_and_offset(limit: int, page: int) -> tuple[int, int]:
    return limit, (page - 1) * limit


class Provider:
    def __init__(self, client: httpx.Client | None = None):
        self.openalex_key = os.getenv("OPENALEX_API_KEY", "").strip()
        self.s2_key = os.getenv("SEMANTIC_SCHOLAR_API_KEY", "").strip()
        self.crossref_mailto = os.getenv("CROSSREF_MAILTO", "").strip()
        self.opencitations_token = os.getenv("OPENCITATIONS_ACCESS_TOKEN", "").strip()
        self.opencitations_enabled = bool(self.opencitations_token) or os.getenv(
            "PAPERLOOM_OPENCITATIONS", ""
        ).lower() in {"1", "true", "yes"}
        self.ttl = max(30, int(os.getenv("PAPERLOOM_PROVIDER_CACHE_SECONDS", "900")))
        self.client = client or httpx.Client(
            timeout=httpx.Timeout(5, connect=2.5), limits=httpx.Limits(max_connections=20)
        )
        self.cache: OrderedDict[tuple, tuple[float, object]] = OrderedDict()
        self.cooldown: dict[str, float] = {}
        self.lock = Lock()

    def _get(self, url: str, params: dict | None = None):
        host = httpx.URL(url).host
        label = HOST_LABELS[host]
        key = (url, tuple(sorted((params or {}).items())))
        current = time.monotonic()
        with self.lock:
            cached = self.cache.get(key)
            if cached and current - cached[0] < self.ttl:
                self.cache.move_to_end(key)
                return cached[1], None
            if self.cooldown.get(host, 0) > current:
                return (cached[1] if cached else None), f"{label} rate limit reached. Try again shortly."

        headers = {"Accept": "application/json", "User-Agent": "Paperloom/0.1"}
        if host == "api.openalex.org" and self.openalex_key:
            headers["Authorization"] = f"Bearer {self.openalex_key}"
        if host == "api.semanticscholar.org" and self.s2_key:
            headers["x-api-key"] = self.s2_key
        if host == "api.opencitations.net" and self.opencitations_token:
            headers["Authorization"] = self.opencitations_token
        if host == "api.crossref.org" and self.crossref_mailto:
            params = {**(params or {}), "mailto": self.crossref_mailto}
        warning = f"{label} is temporarily unavailable."
        for attempt in range(2):
            try:
                response = self.client.get(url, params=params, headers=headers)
            except httpx.RequestError:
                continue
            if response.status_code == 404:
                return None, None
            if response.status_code == 429:
                warning = f"{label} rate limit reached. Try again shortly."
                delay = retry_delay(response.headers.get("Retry-After"), attempt)
                if attempt == 0 and delay <= 1:
                    time.sleep(delay)
                    continue
                with self.lock:
                    self.cooldown[host] = time.monotonic() + min(86_400, max(10, delay))
                break
            if response.status_code in {401, 403}:
                warning = f"{label} denied this request. Check its API configuration."
                break
            if response.status_code >= 500:
                continue
            if not response.is_success:
                warning = f"{label} could not complete this request."
                break
            try:
                value = response.json()
            except ValueError:
                break
            with self.lock:
                self.cache[key] = (time.monotonic(), value)
                self.cache.move_to_end(key)
                while len(self.cache) > 256:
                    self.cache.popitem(last=False)
            return value, None
        if cached:
            return cached[1], warning + " Using cached data."
        return None, warning

    def _openalex_work(self, identifier: str):
        return self._get(f"{OPENALEX}/{identifier}")

    def _crossref_work(self, doi: str):
        data, warning = self._get(f"{CROSSREF}/{quote(doi, safe='/')}")
        return (
            normalize_crossref(data["message"])
            if isinstance(data, dict) and isinstance(data.get("message"), dict)
            else None
        ), warning

    def search(self, q: str, page: int = 1, per_page: int = 20):
        doi = normalize_doi(q)
        if doi:
            if page > 1:
                return [], False, []
            with ThreadPoolExecutor(max_workers=2) as pool:
                indexed = pool.submit(self._openalex_work, doi_url(doi))
                crossref = pool.submit(self._crossref_work, doi)
                data, openalex_warning = indexed.result()
                crossref_paper, crossref_warning = crossref.result()
            primary = normalize_openalex(data) if isinstance(data, dict) and data.get("id") else None
            papers = deduplicate(item for item in (primary, crossref_paper) if item)
            if not papers and self.s2_key:
                data, s2_warning = self._get(f"{S2}/DOI:{quote(doi, safe='/')}", {"fields": S2_FIELDS})
                return (
                    ([normalize_s2(data)] if isinstance(data, dict) and data.get("paperId") else []),
                    False,
                    [value for value in (openalex_warning, crossref_warning, s2_warning) if value],
                )
            return papers, False, [value for value in (openalex_warning, crossref_warning) if value]

        per_page, offset = size_and_offset(per_page, page)
        data, warning = self._get(OPENALEX, {"search": q, "page": page, "per_page": per_page})
        warnings = [warning] if warning else []
        if isinstance(data, dict) and data.get("results"):
            return (
                deduplicate(normalize_openalex(work) for work in data["results"]),
                (offset + per_page < min(10_000, (data.get("meta") or {}).get("count", 0))),
                warnings,
            )

        if self.s2_key and offset < 1000:
            results, warning = self._get(
                S2 + "/search", {"query": q, "offset": offset, "limit": per_page, "fields": S2_FIELDS}
            )
            if warning:
                warnings.append(warning)
            if isinstance(results, dict) and results.get("data"):
                return (
                    deduplicate(normalize_s2(work) for work in results["data"]),
                    (offset + per_page < min(1000, results.get("total", 0))),
                    warnings,
                )
        if isinstance(data, dict) and isinstance(data.get("results"), list):
            return [], False, warnings

        fallback, warning = self._get(CROSSREF, {"query.bibliographic": q, "rows": per_page, "offset": offset})
        if warning:
            warnings.append(warning)
        message = fallback.get("message") if isinstance(fallback, dict) else None
        if isinstance(message, dict):
            return (
                deduplicate(normalize_crossref(work) for work in message.get("items", [])),
                (offset + per_page < min(9900, message.get("total-results", 0))),
                warnings,
            )
        return [], False, warnings

    def get(self, paper_id: str) -> dict | None:
        openalex = normalize_openalex_id(paper_id)
        doi = normalize_doi(paper_id)
        if openalex or doi:
            data, _ = self._openalex_work(openalex or doi_url(doi))
            if isinstance(data, dict) and data.get("id"):
                return normalize_openalex(data)
        return self._crossref_work(doi)[0] if doi else None

    @staticmethod
    def _s2_identifier(ids: dict) -> str | None:
        for kind, prefix in (("semantic_scholar", ""), ("doi", "DOI:"), ("arxiv", "ARXIV:"), ("pmid", "PMID:")):
            if value := ids.get(kind):
                return prefix + quote(value, safe="/")
        return None

    def enrich(self, paper: dict):
        ids = identifiers(paper)
        warnings = []
        jobs = {}
        with ThreadPoolExecutor(max_workers=3) as pool:
            if doi := ids.get("doi"):
                if "crossref" not in paper.get("sources", []):
                    jobs["crossref"] = pool.submit(self._crossref_work, doi)
                if self.opencitations_enabled:
                    jobs["opencitations"] = pool.submit(
                        self._get, f"{OPENCITATIONS}/citation-count/doi:{quote(doi, safe='/')}"
                    )
            if self.s2_key and (s2_id := self._s2_identifier(ids)):
                jobs["semantic_scholar"] = pool.submit(self._get, f"{S2}/{s2_id}", {"fields": S2_FIELDS})
            for provider, job in jobs.items():
                data, warning = job.result()
                if warning:
                    warnings.append(warning)
                if provider == "crossref" and data:
                    paper = merge_papers(paper, data)
                if provider == "semantic_scholar" and isinstance(data, dict) and data.get("paperId"):
                    candidate = normalize_s2(data)
                    if same_paper(paper, candidate):
                        paper = merge_papers(paper, candidate)
                if provider == "opencitations" and isinstance(data, list) and data:
                    count = str(data[0].get("count", ""))
                    if count.isdigit():
                        record = paper_record(provider=provider, ids=ids, count=int(count))
                        paper = merge_papers(paper, record)
        return paper, warnings

    def _openalex_neighbors(self, paper: dict, direction: str, limit: int, page: int):
        oa_id = identifiers(paper).get("openalex")
        warnings = []
        if not oa_id and (doi := identifiers(paper).get("doi")):
            work, warning = self._openalex_work(doi_url(doi))
            if warning:
                warnings.append(warning)
            if isinstance(work, dict):
                paper = merge_papers(paper, normalize_openalex(work))
                oa_id = identifiers(paper).get("openalex")
        if not oa_id:
            return [], False, warnings

        _, offset = size_and_offset(limit, page)
        if direction in {"references", "related"}:
            field = "references" if direction == "references" else "related_work_ids"
            work_ids = unique(normalize_openalex_id(value) for value in paper.get(field) or [])
            work_ids = [value for value in work_ids if value]
            if not work_ids:
                work, warning = self._openalex_work(oa_id)
                if warning:
                    warnings.append(warning)
                work_ids = normalize_openalex(work)[field] if isinstance(work, dict) else []
            batch = work_ids[offset : offset + limit]
            if not batch:
                return [], False, warnings
            params = {"filter": "openalex:" + "|".join(batch), "per_page": len(batch)}
            more = offset + limit < len(work_ids)
        else:
            params = {"filter": f"cites:{oa_id}", "per_page": limit, "page": page, "sort": "cited_by_count:desc"}
            more = False

        results, warning = self._get(OPENALEX, params)
        if warning:
            warnings.append(warning)
        if not isinstance(results, dict):
            return [], False, warnings
        if direction == "citations":
            more = offset + limit < min(10_000, (results.get("meta") or {}).get("count", 0))
        rows = [
            {"paper": normalize_openalex(work), "direction": direction, "provider": "openalex", "contexts": []}
            for work in results.get("results") or []
        ]
        return rows, more, warnings

    def _s2_neighbors(self, paper: dict, direction: str, limit: int, page: int):
        identifier = self._s2_identifier(identifiers(paper))
        if not self.s2_key or not identifier:
            return [], False, []
        if direction == "related":
            if page > 1:
                return [], False, []
            data, warning = self._get(f"{S2_RECOMMENDATIONS}/{identifier}", {"limit": limit, "fields": S2_FIELDS})
            papers = data.get("recommendedPapers", []) if isinstance(data, dict) else []
            return (
                [
                    {
                        "paper": normalize_s2(work),
                        "direction": direction,
                        "provider": "semantic_scholar",
                        "contexts": [],
                    }
                    for work in papers
                ],
                False,
                [warning] if warning else [],
            )
        _, offset = size_and_offset(limit, page)
        endpoint = "citingPaper" if direction == "citations" else "citedPaper"
        data, warning = self._get(
            f"{S2}/{identifier}/{direction}",
            {
                "limit": limit,
                "offset": offset,
                "fields": "contexts," + ",".join(f"{endpoint}.{name}" for name in S2_FIELDS.split(",")),
            },
        )
        if not isinstance(data, dict):
            return [], False, [warning] if warning else []
        rows = [
            {
                "paper": normalize_s2(item[endpoint]),
                "direction": direction,
                "provider": "semantic_scholar",
                "contexts": item.get("contexts") or [],
            }
            for item in data.get("data") or []
            if isinstance(item.get(endpoint), dict)
        ]
        return rows, data.get("next") is not None, [warning] if warning else []

    def _opencitations_neighbors(self, doi: str, direction: str, limit: int, page: int):
        data, warning = self._get(f"{OPENCITATIONS}/{direction}/doi:{quote(doi, safe='/')}")
        if not isinstance(data, list):
            return [], False, [warning] if warning else []
        _, offset = size_and_offset(limit, page)
        field = "citing" if direction == "citations" else "cited"
        all_dois = unique(
            target
            for item in data
            if isinstance(item, dict)
            if (match := re.search(r"\bdoi:(10\.\S+)", item.get(field, "")))
            if (target := normalize_doi(match[1])) and target != doi
        )
        rows = [
            {
                "paper": paper_record(provider="opencitations", title=target, ids={"doi": target}),
                "direction": direction,
                "provider": "opencitations",
                "contexts": [],
            }
            for target in all_dois[offset : offset + limit]
        ]
        return rows, offset + limit < len(all_dois), [warning] if warning else []

    def _crossref_references(self, doi: str, limit: int, page: int):
        work, warning = self._crossref_work(doi)
        if not work:
            return [], False, [warning] if warning else []
        _, offset = size_and_offset(limit, page)
        refs = work["references"]
        rows = [
            {
                "paper": paper_record(provider="crossref", title=target, ids={"doi": target}),
                "direction": "references",
                "provider": "crossref",
                "contexts": [],
            }
            for target in refs[offset : offset + limit]
        ]
        return rows, offset + limit < len(refs), [warning] if warning else []

    def _neighbors(self, paper: dict, direction: str, limit: int, page: int):
        ids = identifiers(paper)
        doi = ids.get("doi")
        use_scholar = bool(self.s2_key and self._s2_identifier(ids))
        use_opencitations = bool(self.opencitations_enabled and doi and direction != "related")
        supplemental = int(use_scholar) + int(use_opencitations)
        supplemental_limit = max(1, limit // (supplemental + 2))
        primary_limit = max(1, limit - supplemental * supplemental_limit)
        with ThreadPoolExecutor(max_workers=3) as pool:
            openalex = pool.submit(self._openalex_neighbors, paper, direction, primary_limit, page)
            scholar = (
                pool.submit(self._s2_neighbors, paper, direction, supplemental_limit, page) if use_scholar else None
            )
            additional = (
                pool.submit(self._opencitations_neighbors, doi, direction, supplemental_limit, page)
                if use_opencitations
                else None
            )
            rows, more, warnings = openalex.result()
            for job in (scholar, additional):
                if job:
                    extra, has_more, extra_warnings = job.result()
                    rows.extend(extra)
                    more = more or has_more
                    warnings.extend(extra_warnings)
        if not rows and doi and direction == "references":
            additional_rows, has_more, extra_warnings = self._crossref_references(doi, limit, page)
            rows.extend(additional_rows)
            more = more or has_more
            warnings.extend(extra_warnings)
        rows = [row for row in rows if row["paper"]["id"] and not same_paper(paper, row["paper"])]

        # Bound unique neighbors while retaining every matching provider at this page.
        selected = []
        result = []
        for row in rows:
            candidate = row["paper"]
            if not any(same_paper(candidate, previous) for previous in selected):
                if len(selected) >= limit:
                    continue
                selected.append(candidate)
            result.append(row)
        return self._hydrate_partial(result), more, warnings

    def _hydrate_partial(self, rows: list[dict]) -> list[dict]:
        # Resolve DOI-only neighbors in one batch. Keep a partial record if the index misses it.
        targets = unique(
            row["paper"]["identifiers"]["doi"]
            for row in rows
            if row["paper"]["title"] == row["paper"]["identifiers"].get("doi")
            and not any(
                other["paper"]["title"] != row["paper"]["title"] and same_paper(row["paper"], other["paper"])
                for other in rows
            )
        )
        if not targets or any("|" in doi or "," in doi for doi in targets):
            return rows
        data, _ = self._get(
            OPENALEX, {"filter": "doi:" + "|".join(doi_url(doi) for doi in targets), "per_page": len(targets)}
        )
        indexed = (normalize_openalex(work) for work in (data or {}).get("results", []))
        by_doi = {item["identifiers"].get("doi"): item for item in indexed}
        for row in rows:
            candidate = row["paper"]
            if full := by_doi.get(candidate["identifiers"].get("doi")):
                row["paper"] = merge_papers(full, candidate)
        return rows

    def expand(self, paper: dict, limit: int = 12, direction: str = "both", page: int = 1):
        if direction != "both":
            return self._neighbors(paper, direction, limit, page)
        if limit == 1:
            # Alternate directions and preserve each direction's independent page.
            current = "references" if page % 2 else "citations"
            rows, more, warnings = self._neighbors(paper, current, 1, (page + 1) // 2)
            if more:
                return rows, True, warnings
            return rows, bool(more or page < 2), warnings
        with ThreadPoolExecutor(max_workers=2) as pool:
            references = pool.submit(self._neighbors, paper, "references", (limit + 1) // 2, page)
            citing = pool.submit(self._neighbors, paper, "citations", max(1, limit // 2), page)
            outgoing, outgoing_more, outgoing_warnings = references.result()
            incoming, incoming_more, incoming_warnings = citing.result()
        return outgoing + incoming, outgoing_more or incoming_more, unique(outgoing_warnings + incoming_warnings)


provider = Provider()
