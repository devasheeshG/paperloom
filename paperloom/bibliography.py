"""Normalize bibliographic records without losing provider provenance."""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable
from hashlib import sha256
from html import unescape
from urllib.parse import quote, unquote, urlsplit

IDENTIFIER_ORDER = ("doi", "arxiv", "pmid", "openalex", "semantic_scholar")
COUNT_ORDER = ("openalex", "semantic_scholar", "crossref", "opencitations")
VERSION_RELATIONS = {
    "has-preprint",
    "is-preprint-of",
    "has-version",
    "is-version-of",
    "is-identical-to",
    "is-variant-form-of",
    "is-original-form-of",
    "replaces",
    "is-replaced-by",
}


def normalize_doi(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    doi = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)", "", value.strip(), flags=re.IGNORECASE)
    doi = unquote(doi).casefold()
    return doi if re.fullmatch(r"10\.\d{4,9}/\S+", doi) else None


def normalize_openalex_id(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    identifier = value.rstrip("/").rsplit("/", 1)[-1].upper()
    return identifier if re.fullmatch(r"W\d+", identifier) else None


def normalize_arxiv(value: str | None) -> str | None:
    if not value:
        return None
    match = re.fullmatch(
        r"(?:https?://(?:www\.)?arxiv\.org/(?:abs|pdf)/|(?:10\.48550/)?arxiv:\s*)?"
        r"(\d{4}\.\d{4,5}|[a-z][a-z.\-]+/\d{7})(?:v\d+)?(?:\.pdf)?/?",
        str(value).strip(),
        flags=re.IGNORECASE,
    )
    return match[1].casefold() if match else None


def normalize_pmid(value: str | int | None) -> str | None:
    match = re.fullmatch(r"(?:https?://[^/]+/(?:pubmed/)?|pmid:\s*)?(\d+)/?", str(value), re.IGNORECASE)
    return match[1] if match else None


def plain_text(value: str | None) -> str:
    return " ".join(unescape(re.sub(r"<[^>]*>", " ", value or "")).split())


def abstract_from_inverted(index: dict | None) -> str:
    if not isinstance(index, dict):
        return ""
    terms = (
        (position, word)
        for word, positions in index.items()
        if isinstance(positions, list)
        for position in positions
        if isinstance(position, int)
    )
    return " ".join(word for _, word in sorted(terms))


def safe_url(value: str | None) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = urlsplit(value)
    except ValueError:
        return None
    return value if parsed.scheme in {"http", "https"} and parsed.hostname else None


def doi_url(doi: str) -> str:
    return "https://doi.org/" + quote(doi, safe="/")


def normalized_text(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).casefold()
    return " ".join("".join(character if character.isalnum() else " " for character in value).split())


def metadata_key(paper: dict) -> str | None:
    authors = paper.get("authors") or []
    year = paper.get("year")
    title = normalized_text(paper.get("title") or "")
    if title and title != "untitled paper" and authors and year:
        return f"{title}|{year}|{normalized_text(authors[0])}"
    return None


def identifiers(paper: dict) -> dict[str, str]:
    ids = paper.get("identifiers") or {}
    doi = normalize_doi(ids.get("doi"))
    normalized = {
        "doi": doi,
        "arxiv": normalize_arxiv(ids.get("arxiv")) or normalize_arxiv(doi),
        "pmid": normalize_pmid(ids.get("pmid")),
        "openalex": normalize_openalex_id(ids.get("openalex")),
        "semantic_scholar": str(ids.get("semantic_scholar") or "").strip().lower(),
    }
    return {kind: value for kind, value in normalized.items() if value}


def paper_key(paper: dict) -> str:
    ids = identifiers(paper)
    for kind in IDENTIFIER_ORDER:
        if kind in ids:
            return ids[kind]
    return metadata_key(paper) or ""


def numeric_count(value: object) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
        return value
    return None


def location(url=None, pdf_url=None, name=None, is_open=False, version=None, provider=None) -> dict:
    return {
        "url": safe_url(url),
        "pdf_url": safe_url(pdf_url),
        "name": name,
        "is_open": bool(is_open),
        "version": version,
        "provider": provider,
    }


def unique(items: Iterable) -> list:
    result = []
    for item in items:
        if item not in result:
            result.append(item)
    return result


def paper_record(
    *,
    provider: str,
    title=None,
    authors=(),
    year=None,
    venue=None,
    abstract=None,
    ids=None,
    count=None,
    reference_count=None,
    locations=(),
    versions=(),
    references=(),
) -> dict:
    paper = {
        "title": plain_text(title) or "Untitled paper",
        "authors": [author for author in authors if author],
        "year": year if isinstance(year, int) else None,
        "venue": plain_text(venue) or None,
        "abstract": plain_text(abstract),
        "identifiers": identifiers({"identifiers": ids}),
        "citations": {provider: count} if numeric_count(count) is not None else {},
        "citation_count": numeric_count(count),
        "references_count": numeric_count(reference_count),
        "locations": unique(item for item in locations if item["url"] or item["pdf_url"]),
        "versions": unique(versions),
        "references": unique(references),
        "sources": [provider],
    }
    key = paper_key(paper)
    # Keep the public paper_key helper readable while namespacing stored IDs so
    # an identifier from one namespace can never collide with another.
    ids = identifiers(paper)
    key_kind = next((kind for kind in IDENTIFIER_ORDER if kind in ids), "metadata")
    namespaced_key = f"{key_kind}:{key}" if key else ""
    paper["id"] = "p_" + sha256(namespaced_key.encode()).hexdigest()[:32] if namespaced_key else ""
    return paper


def normalize_openalex(work: dict) -> dict:
    ids = work.get("ids") or {}
    primary = work.get("primary_location") or {}
    paper = paper_record(
        provider="openalex",
        title=work.get("title") or work.get("display_name"),
        authors=((author.get("author") or {}).get("display_name") for author in work.get("authorships") or []),
        year=work.get("publication_year"),
        venue=(primary.get("source") or {}).get("display_name"),
        abstract=abstract_from_inverted(work.get("abstract_inverted_index")),
        ids={
            "doi": ids.get("doi") or work.get("doi"),
            "arxiv": ids.get("arxiv")
            or next(
                (
                    identifier
                    for item in work.get("locations") or []
                    if (identifier := normalize_arxiv(item.get("landing_page_url"))) is not None
                ),
                None,
            ),
            "pmid": ids.get("pmid"),
            "openalex": work.get("id") or ids.get("openalex"),
        },
        count=work.get("cited_by_count"),
        reference_count=work.get("referenced_works_count"),
        locations=(
            location(
                item.get("landing_page_url"),
                item.get("pdf_url"),
                (item.get("source") or {}).get("display_name"),
                item.get("is_oa"),
                item.get("version"),
                "openalex",
            )
            for item in [primary, *(work.get("locations") or [])]
        ),
        references=(
            identifier for item in work.get("referenced_works") or [] if (identifier := normalize_openalex_id(item))
        ),
    )
    paper["related_work_ids"] = [
        identifier for item in work.get("related_works") or [] if (identifier := normalize_openalex_id(item))
    ]
    if paper["references_count"] is None and isinstance(work.get("referenced_works"), list):
        paper["references_count"] = len(paper["references"])
    return paper


def normalize_s2(work: dict) -> dict:
    ids = work.get("externalIds") or {}
    pdf = work.get("openAccessPdf") or {}
    return paper_record(
        provider="semantic_scholar",
        title=work.get("title"),
        authors=(author.get("name") for author in work.get("authors") or []),
        year=work.get("year"),
        venue=work.get("venue"),
        abstract=work.get("abstract"),
        ids={
            "doi": ids.get("DOI"),
            "arxiv": ids.get("ArXiv"),
            "pmid": ids.get("PubMed"),
            "semantic_scholar": work.get("paperId"),
        },
        count=work.get("citationCount"),
        reference_count=work.get("referenceCount"),
        locations=[
            location(
                work.get("url"),
                pdf.get("url"),
                "Semantic Scholar",
                work.get("isOpenAccess"),
                provider="semantic_scholar",
            )
        ],
    )


def normalize_crossref(work: dict) -> dict:
    doi = normalize_doi(work.get("DOI"))
    dates = (work.get("published") or work.get("issued") or {}).get("date-parts") or []
    return paper_record(
        provider="crossref",
        title=next(iter(work.get("title") or []), None),
        authors=(
            " ".join(part for part in (author.get("given"), author.get("family")) if part) or author.get("name")
            for author in work.get("author") or []
        ),
        year=next(iter(dates[0]), None) if dates and dates[0] else None,
        venue=next(iter(work.get("container-title") or []), None),
        abstract=work.get("abstract"),
        ids={"doi": doi},
        count=work.get("is-referenced-by-count"),
        reference_count=work.get("references-count"),
        locations=[
            location(
                work.get("URL") or (doi_url(doi) if doi else None), name=work.get("publisher"), provider="crossref"
            ),
            *(
                location(pdf_url=link.get("URL"), version=link.get("content-version"), provider="crossref")
                for link in work.get("link") or []
                if link.get("content-type") == "application/pdf"
            ),
        ],
        versions=(
            {
                "kind": relation,
                "identifier": value["id"],
                "identifier_type": value.get("id-type"),
                "url": doi_url(target_doi) if target_doi else safe_url(value["id"]),
                "provider": "crossref",
            }
            for relation, values in (work.get("relation") or {}).items()
            if relation in VERSION_RELATIONS
            for value in values or []
            if value.get("id")
            for target_doi in [normalize_doi(value["id"])]
        ),
        references=(target for value in work.get("reference") or [] if (target := normalize_doi(value.get("DOI")))),
    )


def merge_papers(primary: dict, secondary: dict) -> dict:
    merged = {**secondary, **primary}
    for field in ("authors", "year", "venue", "abstract"):
        merged[field] = primary.get(field) or secondary.get(field)
    if primary.get("title") in (None, "", "Untitled paper", primary.get("identifiers", {}).get("doi")):
        merged["title"] = secondary.get("title") or primary.get("title")
    merged["identifiers"] = {**identifiers(secondary), **identifiers(primary)}
    for field in ("locations", "versions", "references", "sources", "related_work_ids"):
        merged[field] = unique([*(primary.get(field) or []), *(secondary.get(field) or [])])
    counts = {**secondary.get("citations", {}), **primary.get("citations", {})}
    merged["citations"] = counts
    merged["citation_count"] = next((counts[source] for source in COUNT_ORDER if source in counts), None)
    if primary.get("references_count") is None:
        merged["references_count"] = secondary.get("references_count")
    return merged


def same_paper(first: dict, second: dict) -> bool:
    first_ids, second_ids = identifiers(first), identifiers(second)
    for kind in IDENTIFIER_ORDER:
        if kind in first_ids and kind in second_ids:
            return first_ids[kind] == second_ids[kind]
    return bool(metadata_key(first) and metadata_key(first) == metadata_key(second))


def deduplicate(papers: Iterable[dict]) -> list[dict]:
    result: list[dict] = []
    for paper in papers:
        if not paper["id"]:
            continue
        for index, previous in enumerate(result):
            if same_paper(previous, paper):
                result[index] = merge_papers(previous, paper)
                break
        else:
            result.append(paper)
    return result
