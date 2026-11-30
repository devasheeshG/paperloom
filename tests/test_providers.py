import httpx

from paperloom.bibliography import deduplicate
from paperloom.providers import (
    Provider,
    abstract_from_inverted,
    normalize_doi,
    normalize_openalex,
    normalize_s2,
    paper_key,
)


def test_doi_normalization_removes_url_and_case_noise():
    assert normalize_doi(" https://doi.org/10.1234/ABC.7 ") == "10.1234/abc.7"
    assert normalize_doi("https://dx.doi.org/10.1234/ABC.7") == "10.1234/abc.7"
    assert normalize_doi("") is None


def test_inverted_abstract_is_reconstructed_in_position_order():
    assert abstract_from_inverted({"world": [1], "Hello": [0], "again": [2]}) == "Hello world again"


def test_openalex_normalization_preserves_identifiers_locations_and_counts():
    normalized = normalize_openalex(
        {
            "id": "https://openalex.org/W123",
            "title": "A paper",
            "publication_year": 2024,
            "ids": {"doi": "https://doi.org/10.1000/ABC", "arxiv": "2401.00001"},
            "authorships": [{"author": {"display_name": "Ada Example"}}],
            "cited_by_count": 12,
            "locations": [{"landing_page_url": "https://example.test/paper", "is_oa": True}],
            "referenced_works": ["https://openalex.org/W9"],
        }
    )
    assert paper_key(normalized) == "10.1000/abc"
    assert normalized["id"]
    assert normalized["identifiers"]["openalex"] == "W123"
    assert normalized["citation_count"] == 12
    assert normalized["authors"] == ["Ada Example"]
    assert normalized["locations"][0]["is_open"] is True
    assert normalized["references"] == ["W9"]


def test_semantic_scholar_and_openalex_records_dedupe_by_doi():
    openalex = normalize_openalex({"id": "W123", "title": "Paper", "ids": {"doi": "10.1000/ABC"}, "cited_by_count": 12})
    s2 = normalize_s2({"paperId": "s2-1", "title": "Paper", "externalIds": {"DOI": "10.1000/abc"}, "citationCount": 8})
    assert paper_key(openalex) == paper_key(s2) == "10.1000/abc"
    assert openalex["id"] == s2["id"]
    [merged] = deduplicate([openalex, s2])
    assert merged["citations"] == {"openalex": 12, "semantic_scholar": 8}


def test_search_retries_then_caches_each_page(monkeypatch):
    monkeypatch.setenv("OPENALEX_API_KEY", "testing-key")
    pages_requested = []

    def upstream(request):
        assert request.url.host == "api.openalex.org"
        assert request.headers["Authorization"] == "Bearer testing-key"
        assert request.url.params["search"] == "citation graph"
        page = int(request.url.params["page"])
        pages_requested.append(page)
        if len(pages_requested) == 1:
            return httpx.Response(429, headers={"Retry-After": "0"})
        return httpx.Response(
            200, json={"meta": {"count": 2}, "results": [{"id": f"https://openalex.org/W{page}", "title": "Result"}]}
        )

    with httpx.Client(transport=httpx.MockTransport(upstream)) as http:
        provider = Provider(http)
        page1, more1, warnings1 = provider.search("citation graph", page=1, per_page=1)
        assert provider.search("citation graph", page=1, per_page=1) == (page1, more1, warnings1)
        page2, more2, warnings2 = provider.search("citation graph", page=2, per_page=1)
    assert pages_requested == [1, 1, 2]
    assert more1 is True and more2 is False
    assert warnings1 == warnings2 == []
    assert page1[0]["id"] != page2[0]["id"]
