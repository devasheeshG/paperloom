from types import SimpleNamespace

from fastapi.testclient import TestClient

from paperloom import db, main
from paperloom.bibliography import paper_record


def _paper(number: int) -> dict:
    return paper_record(provider="openalex", title=f"Paper {number}", ids={"openalex": f"W{number}"})


def test_internal_ids_use_distinct_identifier_namespaces():
    pmid = paper_record(provider="openalex", title="Journal article", ids={"pmid": "101010"})
    s2 = paper_record(provider="semantic_scholar", title="Conference paper", ids={"semantic_scholar": "101010"})

    assert pmid["id"] != s2["id"]


def test_partial_expansion_advances_then_replays_the_failed_page(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "retry.sqlite3"))
    monkeypatch.setenv("PAPERLOOM_ROOT_USERNAME", "test-root")
    monkeypatch.setenv("PAPERLOOM_ROOT_PASSWORD", "test-root-credential-123")
    monkeypatch.setenv("PAPERLOOM_SECURE_COOKIE", "false")
    tick = 1000.0
    monkeypatch.setattr(main, "time", SimpleNamespace(time=lambda: tick))
    seed, first, second = (_paper(number) for number in range(1, 4))
    calls = []

    def item(paper, provider):
        return {"paper": paper, "direction": "references", "provider": provider, "contexts": []}

    def expand(source, limit, direction, page):
        calls.append(page)
        if calls == [1]:
            return [item(first, "openalex")], True, ["Semantic Scholar rate limit reached. Try again shortly."]
        if page == 2:
            return [item(second, "openalex")], False, []
        return [item(first, "semantic_scholar")], False, []

    monkeypatch.setattr(main.provider, "expand", expand)
    monkeypatch.setattr(main.provider, "search", lambda query, page: ([seed], False, []))

    with TestClient(main.app) as client:
        login = client.post("/api/auth/login", json={"username": "test-root", "password": "test-root-credential-123"})
        assert login.is_success, login.text
        project = client.post("/api/projects", json={"name": "Retry graph"})
        assert project.is_success, project.text
        path = "/api/projects/" + project.json()["id"]
        assert client.get("/api/papers/search", params={"q": "paper"}).is_success
        assert client.post(path + "/seeds", json={"paper_id": seed["id"]}).is_success
        start = client.post(path + "/expand", json={}).json()
        assert start["expansion"]["page"] == 1 and start["expansion"]["has_more"]

        forward = client.post(path + "/expand", json={}).json()
        assert forward["expansion"]["page"] == 2 and forward["expansion"]["added"] == 1
        pending = client.post(path + "/expand", json={}).json()
        assert pending["expansion"]["has_more"] and calls == [1, 2]

        tick += 21
        recovered = client.post(path + "/expand", json={}).json()
        assert not recovered["expansion"]["has_more"]
        assert recovered["expansion"]["added"] == 0
        assert calls == [1, 2, 1]
        assert recovered["edges"][0]["providers"] == ["openalex", "semantic_scholar"]
