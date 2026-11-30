from __future__ import annotations

import csv
import io

import pytest
from fastapi.testclient import TestClient

import mcp_server
from paperloom import db as db_module
from paperloom import main
from paperloom.providers import normalize_openalex

ROOT_USERNAME = "root-test"
ROOT_PASSWORD = "root-password-123"


@pytest.fixture()
def api(tmp_path, monkeypatch):
    monkeypatch.setenv("PAPERLOOM_ROOT_USERNAME", ROOT_USERNAME)
    monkeypatch.setenv("PAPERLOOM_ROOT_PASSWORD", ROOT_PASSWORD)
    database = str(tmp_path / "paperloom.sqlite3")
    monkeypatch.setenv("PAPERLOOM_DB_PATH", database)
    monkeypatch.setattr(db_module, "DB_PATH", database)
    with TestClient(main.app) as client:
        yield client


def _login(api, username: str, password: str) -> dict[str, str]:
    # Keep bearer sessions independent from the browser cookie jar. The API
    # rotates a prior cookie session on login, while agents may hold several
    # workspace tokens concurrently.
    api.cookies.clear()
    response = api.post("/api/auth/login", json={"username": username, "password": password})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['token']}"}


def _root(api) -> dict[str, str]:
    return _login(api, ROOT_USERNAME, ROOT_PASSWORD)


def _user(api, root, username: str) -> tuple[str, dict[str, str]]:
    password = f"pw-for-{username}-123"
    response = api.post("/api/users", headers=root, json={"username": username, "password": password})
    assert response.is_success, response.text
    return response.json()["id"], _login(api, username, password)


def _project(api, user: dict[str, str], name: str) -> str:
    response = api.post("/api/projects", headers=user, json={"name": name})
    assert response.is_success, response.text
    return response.json()["id"]


def test_bootstrap_is_idempotent_and_stored_password_is_hashed(api):
    assert api.get("/api/projects").status_code == 401
    assert api.post("/api/auth/login", json={"username": ROOT_USERNAME, "password": "wrong"}).status_code == 401
    root = _root(api)
    with TestClient(main.app):
        pass
    users = api.get("/api/users", headers=root).json()
    assert len(users) == 1
    assert users[0]["is_root"] is True
    assert "password_hash" not in users[0]
    with db_module.db() as database:
        stored = database.execute("SELECT password_hash FROM users WHERE is_root=1").fetchone()["password_hash"]
    assert ROOT_PASSWORD not in stored


def test_root_can_bootstrap_and_sign_in_with_an_email(tmp_path, monkeypatch):
    email = "root@example.com"
    monkeypatch.setenv("PAPERLOOM_ROOT_USERNAME", email)
    monkeypatch.setenv("PAPERLOOM_ROOT_PASSWORD", ROOT_PASSWORD)
    monkeypatch.setattr(db_module, "DB_PATH", str(tmp_path / "email-root.sqlite3"))
    with TestClient(main.app) as api:
        root = _login(api, email.upper(), ROOT_PASSWORD)
        user = api.get("/api/auth/me", headers=root).json()
        assert user["username"] == email
        assert user["is_root"] is True


def test_user_disable_and_logout_revoke_authentication(api):
    root = _root(api)
    user_id, reader = _user(api, root, "reader")
    assert api.get("/api/users", headers=reader).status_code == 403
    assert api.get("/api/auth/me", headers=reader).status_code == 200
    assert api.post("/api/auth/logout", headers=reader).is_success
    assert api.get("/api/auth/me", headers=reader).status_code == 401

    reader = _login(api, "reader", "pw-for-reader-123")
    assert api.patch(f"/api/users/{user_id}", headers=root, json={"disabled": True}).is_success
    assert api.get("/api/auth/me", headers=reader).status_code == 401
    assert api.post("/api/auth/login", json={"username": "reader", "password": "pw-for-reader-123"}).status_code == 401


def test_project_isolation_and_sharing_permissions(api):
    root = _root(api)
    reader_id, reader = _user(api, root, "reader")
    outsider_id, outsider = _user(api, root, "outsider")
    private_id = _project(api, reader, "Reader review")
    project_id = _project(api, root, "Root review")
    path = f"/api/projects/{project_id}"

    assert [project["id"] for project in api.get("/api/projects", headers=reader).json()] == [private_id]
    assert api.get(path, headers=reader).status_code == 403
    assert api.get(f"/api/projects/{private_id}/graph", headers=root).status_code == 403
    assert api.get(f"{path}/export?format=json", headers=outsider).status_code == 403

    assert api.put(f"{path}/shares", headers=root, json={"user_id": reader_id, "role": "viewer"}).is_success
    assert api.get(path, headers=reader).json()["role"] == "viewer"
    assert api.patch(path, headers=reader, json={"name": "Viewer edit"}).status_code == 403
    assert api.post(f"{path}/seeds", headers=reader, json={"paper_id": "other"}).status_code == 403
    assert api.post(f"{path}/expand", headers=reader, json={}).status_code == 403

    assert api.put(f"{path}/shares", headers=root, json={"user_id": reader_id, "role": "editor"}).is_success
    assert api.get(path, headers=reader).json()["role"] == "editor"
    assert api.put(f"{path}/shares", headers=reader, json={"user_id": outsider_id, "role": "viewer"}).status_code == 403
    assert api.delete(f"{path}/shares/{reader_id}", headers=root).is_success
    assert api.get(f"{path}/graph", headers=reader).status_code == 403

    response = api.patch(path, headers=root, json={"name": "Root revision", "archived": True})
    assert response.is_success, response.text
    assert response.json()["name"] == "Root revision"
    assert response.json()["archived"] is True


def _paper(identifier: str, title: str, year: int) -> dict:
    return normalize_openalex(
        {
            "id": f"https://openalex.org/{identifier}",
            "title": title,
            "publication_year": year,
            "ids": {"doi": f"https://doi.org/10.1000/{identifier.lower()}"},
            "authorships": [{"author": {"display_name": "Ada Example"}}],
            "cited_by_count": 12,
        }
    )


def test_graph_expansion_and_project_exports(api, monkeypatch):
    seed = _paper("W101", "A paper about citation graphs", 2020)
    reference = _paper("W102", "Prior analysis", 2015)
    citing = _paper("W103", "A modern analysis", 2025)
    calls = []

    def mock_search(query, page=1, per_page=20):
        assert "citation" in query
        return [seed, reference], False, []

    def mock_expand(paper, limit, direction, page=1):
        calls.append((paper["id"], limit, direction, page))
        return (
            [
                {"paper": reference, "direction": "references", "provider": "openalex", "contexts": []},
                {
                    "paper": citing,
                    "direction": "citations",
                    "provider": "semantic_scholar",
                    "contexts": ["Citation context."],
                },
            ],
            False,
            [],
        )

    monkeypatch.setattr(main.provider, "search", mock_search)
    monkeypatch.setattr(main.provider, "expand", mock_expand)

    root = _root(api)
    project_id = _project(api, root, "Citation study")
    path = f"/api/projects/{project_id}"
    search = api.get("/api/papers/search", params={"q": "citation graph"}, headers=root)
    assert search.is_success, search.text
    seed_id, reference_id = [paper["id"] for paper in search.json()["papers"]]
    for paper_id in (seed_id, reference_id):
        added = api.post(f"{path}/seeds", json={"paper_id": paper_id}, headers=root)
        assert added.is_success, added.text
    assert set(added.json()["seeds"]) == {seed_id, reference_id}

    expanded = api.post(f"{path}/expand", json={"paper_id": seed_id, "limit": 3}, headers=root)
    assert expanded.is_success, expanded.text
    graph = expanded.json()
    assert calls == [(seed_id, 3, "both", 1)]
    ids = {paper["title"]: paper["id"] for paper in graph["papers"]}
    citing_id = ids[citing["title"]]
    assert ids[reference["title"]] == reference_id
    edges = {(edge["source"], edge["target"]): edge for edge in graph["edges"]}
    assert set(edges) == {(seed_id, reference_id), (citing_id, seed_id)}
    assert edges[(seed_id, reference_id)]["providers"] == ["openalex"]
    assert edges[(citing_id, seed_id)]["contexts"] == ["Citation context."]

    repeated = api.post(f"{path}/expand", json={"paper_id": seed_id, "limit": 3}, headers=root)
    assert repeated.is_success, repeated.text
    assert len(repeated.json()["edges"]) == 2
    detail = api.get(f"{path}/papers/{seed_id}", headers=root)
    assert detail.is_success, detail.text
    assert [paper["id"] for paper in detail.json()["references"]] == [reference_id]
    assert [paper["id"] for paper in detail.json()["citing"]] == [citing_id]

    for kind, media_type in {"json": "application/json", "csv": "text/csv", "bibtex": "application/x-bibtex"}.items():
        response = api.get(f"{path}/export", params={"format": kind}, headers=root)
        assert response.is_success, response.text
        assert response.headers["content-type"].startswith(media_type)
        assert "attachment" in response.headers["content-disposition"]
        if kind == "json":
            assert set(response.json()["seeds"]) == {seed_id, reference_id}
        elif kind == "csv":
            assert {row["title"] for row in csv.DictReader(io.StringIO(response.text))} == set(ids)
        else:
            assert "@article" in response.text and seed["title"] in response.text


def test_mcp_uses_the_same_authentication_and_sharing_as_the_api(api, monkeypatch):
    root = _root(api)
    user_id, reader = _user(api, root, "reader")
    project_id = _project(api, root, "Shared via MCP")

    class LocalMcpClient:
        def request(self, method, path, payload=None, query=None):
            response = api.request(method, f"/api{path}", headers=reader, json=payload, params=query)
            if response.is_error:
                raise RuntimeError(f"Paperloom API rejected the request ({response.status_code})")
            return response.json()

    monkeypatch.setattr(mcp_server, "client", LocalMcpClient())
    with pytest.raises(RuntimeError, match=r"request \(403\)"):
        mcp_server.get_graph(project_id)

    api.put(f"/api/projects/{project_id}/shares", headers=root, json={"user_id": user_id, "role": "viewer"})
    assert mcp_server.get_graph(project_id)["seeds"] == []
    with pytest.raises(RuntimeError, match=r"request \(403\)"):
        mcp_server.add_seed(project_id, paper_id="other-paper")
