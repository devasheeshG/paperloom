from __future__ import annotations

import os
import re
import sqlite3
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from functools import lru_cache
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel, Field, StringConstraints

from .bibliography import merge_papers, unique
from .db import db, initialize
from .exports import render_export
from .graph_store import canonical_id, load_project_paper, project_snapshot, put_edge, store_paper
from .providers import provider
from .security import SESSION_DAYS, expires, hash_password, now, token, token_digest, verify_password

SESSION_COOKIE = "paperloom_session"
USERNAME = (
    r"^(?:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}|"
    r"[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,63}@"
    r"(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63})$"
)
PROJECT_LIMIT = 250
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Username = Annotated[str, StringConstraints(strip_whitespace=True, max_length=254, pattern=USERNAME)]
Password = Annotated[str, StringConstraints(min_length=8, max_length=256)]
Direction = Literal["both", "references", "citations", "related"]


def uid() -> str:
    return uuid.uuid4().hex


def user_dict(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "username": row["username"],
        "is_root": bool(row["is_root"]),
        "disabled": bool(row["disabled"]),
        "created_at": row["created_at"],
    }


def project_dict(row: sqlite3.Row, role: str) -> dict:
    return {**dict(row), "archived": bool(row["archived"]), "role": role}


def bootstrap() -> None:
    with db() as connection:
        if connection.execute("SELECT 1 FROM users WHERE is_root=1").fetchone():
            return
    username = os.getenv("PAPERLOOM_ROOT_USERNAME", "").strip()
    password = os.getenv("PAPERLOOM_ROOT_PASSWORD", "")
    if not username and not password:
        return
    placeholders = {"change-me", "changeme", "choose-a-strong-password", "replace-this-with-a-strong-password"}
    if (
        len(username) > 254
        or not re.fullmatch(USERNAME, username)
        or not 8 <= len(password) <= 256
        or password.lower() in placeholders
    ):
        raise RuntimeError("Set a valid PAPERLOOM_ROOT_USERNAME and a unique PAPERLOOM_ROOT_PASSWORD before bootstrap")
    password_hash = hash_password(password)
    with db(write=True) as connection:
        if connection.execute("SELECT 1 FROM users WHERE is_root=1").fetchone() is None:
            connection.execute(
                "INSERT INTO users VALUES(?,?,?,?,?,?)",
                (uid(), username, password_hash, 1, 0, now()),
            )


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    initialize()
    bootstrap()
    yield


app = FastAPI(title="Paperloom API", version="0.1.0", lifespan=lifespan)


@app.middleware("http")
async def private_api_response(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "private, no-store"
    return response


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, error: RequestValidationError) -> JSONResponse:
    # Default validation details echo submitted values, including login credentials.
    issues = [{"type": item["type"], "loc": item["loc"], "msg": item["msg"]} for item in error.errors()]
    first = issues[0] if issues else {"loc": ["request"], "msg": "Invalid input"}
    return JSONResponse(
        {"detail": f"{first['loc'][-1]}: {first['msg']}", "errors": issues},
        status_code=422,
    )


def _session_user(connection: sqlite3.Connection, credential: str) -> sqlite3.Row:
    row = connection.execute(
        """SELECT u.*, s.token AS credential FROM sessions s JOIN users u ON u.id=s.user_id
           WHERE s.token=? AND s.expires_at>? AND u.disabled=0""",
        (credential, now()),
    ).fetchone()
    if row is None:
        raise HTTPException(401, "Invalid or expired session")
    return row


def current_user(request: Request) -> sqlite3.Row:
    authorization = request.headers.get("authorization")
    if authorization is not None:
        scheme, _, raw_token = authorization.partition(" ")
        if scheme.lower() != "bearer":
            raise HTTPException(401, "Use Bearer authentication")
    else:
        raw_token = request.cookies.get(SESSION_COOKIE, "")
    if not raw_token or len(raw_token) > 128:
        raise HTTPException(401, "Authentication required")
    with db() as connection:
        return _session_user(connection, token_digest(raw_token))


User = Annotated[sqlite3.Row, Depends(current_user)]


def require_root(user: User) -> sqlite3.Row:
    if not user["is_root"]:
        raise HTTPException(403, "Root access required")
    return user


Root = Annotated[sqlite3.Row, Depends(require_root)]


def project_access(
    connection: sqlite3.Connection,
    project_id: str,
    user: sqlite3.Row,
    required: Literal["read", "graph", "owner", "shares"] = "read",
) -> tuple[sqlite3.Row, str]:
    active = _session_user(connection, user["credential"])
    project = connection.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
    if project is None:
        raise HTTPException(404, "Project not found")

    role = "owner" if project["owner_id"] == active["id"] else None
    if role is None:
        share = connection.execute(
            "SELECT role FROM project_shares WHERE project_id=? AND user_id=?", (project_id, active["id"])
        ).fetchone()
        if share is None:
            raise HTTPException(403, "You do not have access to this project")
        role = share["role"]
    if required == "owner" and role != "owner":
        raise HTTPException(403, "Project owner access required")
    if required == "shares" and (role != "owner" or not active["is_root"]):
        raise HTTPException(403, "Only the root owner can manage project sharing")
    if required == "graph":
        if role == "viewer":
            raise HTTPException(403, "Editor access required")
        if project["archived"]:
            raise HTTPException(409, "Restore the project before editing its graph")
    return project, role


class Login(BaseModel):
    username: Username
    password: str = Field(min_length=1, max_length=256)


class ProjectIn(BaseModel):
    name: Name


class ProjectPatch(BaseModel):
    name: Name | None = None
    archived: bool | None = None


class ShareIn(BaseModel):
    user_id: str
    role: Literal["viewer", "editor"]


class UserIn(BaseModel):
    username: Username
    password: Password


class UserPatch(BaseModel):
    password: Password | None = None
    disabled: bool | None = None


class SeedIn(BaseModel):
    paper_id: str = Field(min_length=1, max_length=160)


class ExpandIn(BaseModel):
    paper_id: str | None = Field(default=None, min_length=1, max_length=160)
    limit: int = Field(default=12, ge=1, le=50)
    direction: Direction = "both"


@lru_cache(maxsize=1)
def _dummy_password_hash() -> str:
    return hash_password(token())


@app.get("/health")
def health() -> dict:
    return {"ok": True, "service": "paperloom"}


@app.post("/api/auth/login")
def login(payload: Login, request: Request, response: Response) -> dict:
    with db() as connection:
        row = connection.execute("SELECT * FROM users WHERE username=? COLLATE NOCASE", (payload.username,)).fetchone()
    valid = verify_password(payload.password, row["password_hash"] if row else _dummy_password_hash())
    if not valid or row is None or row["disabled"]:
        raise HTTPException(401, "Invalid username or password")
    credential = token()
    with db(write=True) as connection:
        current = connection.execute("SELECT password_hash,disabled FROM users WHERE id=?", (row["id"],)).fetchone()
        if current is None or current["disabled"] or current["password_hash"] != row["password_hash"]:
            raise HTTPException(401, "Invalid username or password")
        connection.execute("DELETE FROM sessions WHERE expires_at<=?", (now(),))
        connection.execute("INSERT INTO sessions VALUES(?,?,?)", (token_digest(credential), row["id"], expires()))
    secure = os.getenv("PAPERLOOM_SECURE_COOKIE", "false").lower() in {"1", "true"} or request.url.scheme == "https"
    response.set_cookie(
        SESSION_COOKIE, credential, max_age=SESSION_DAYS * 86400, httponly=True, samesite="strict", secure=secure
    )
    return {"token": credential, "user": user_dict(row)}


@app.post("/api/auth/logout")
def logout(response: Response, user: User) -> dict:
    with db(write=True) as connection:
        connection.execute("DELETE FROM sessions WHERE token=?", (user["credential"],))
    response.delete_cookie(SESSION_COOKIE, httponly=True, samesite="strict")
    return {"ok": True}


@app.get("/api/auth/me")
def me(user: User) -> dict:
    return user_dict(user)


@app.get("/api/users")
def users(user: Root) -> list[dict]:
    with db() as connection:
        _session_user(connection, user["credential"])
        return [user_dict(row) for row in connection.execute("SELECT * FROM users ORDER BY username COLLATE NOCASE")]


@app.post("/api/users")
def create_user(payload: UserIn, user: Root) -> dict:
    user_id = uid()
    password_hash = hash_password(payload.password)
    try:
        with db(write=True) as connection:
            _session_user(connection, user["credential"])
            connection.execute(
                "INSERT INTO users VALUES(?,?,?,?,?,?)",
                (user_id, payload.username, password_hash, 0, 0, now()),
            )
            created = connection.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
    except sqlite3.IntegrityError as error:
        raise HTTPException(409, "Username already exists") from error
    return user_dict(created)


@app.patch("/api/users/{user_id}")
def patch_user(user_id: str, payload: UserPatch, user: Root) -> dict:
    password_hash = hash_password(payload.password) if payload.password else None
    with db(write=True) as connection:
        _session_user(connection, user["credential"])
        row = connection.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "User not found")
        if row["is_root"] and payload.disabled:
            raise HTTPException(400, "Root user cannot be disabled")
        connection.execute(
            "UPDATE users SET password_hash=coalesce(?,password_hash), disabled=coalesce(?,disabled) WHERE id=?",
            (password_hash, payload.disabled, user_id),
        )
        if password_hash or payload.disabled:
            connection.execute("DELETE FROM sessions WHERE user_id=?", (user_id,))
        return user_dict(connection.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone())


@app.get("/api/projects")
def list_projects(user: User) -> list[dict]:
    with db() as connection:
        _session_user(connection, user["credential"])
        rows = connection.execute(
            """SELECT p.*, 'owner' role FROM projects p WHERE owner_id=?
               UNION ALL
               SELECT p.*,s.role FROM projects p JOIN project_shares s ON s.project_id=p.id WHERE s.user_id=?
               ORDER BY updated_at DESC""",
            (user["id"], user["id"]),
        )
        return [project_dict(row, row["role"]) for row in rows]


@app.post("/api/projects")
def create_project(payload: ProjectIn, user: User) -> dict:
    project_id = uid()
    timestamp = now()
    with db(write=True) as connection:
        _session_user(connection, user["credential"])
        connection.execute(
            "INSERT INTO projects VALUES(?,?,?,?,?,?)",
            (project_id, payload.name, user["id"], 0, timestamp, timestamp),
        )
        return project_dict(connection.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone(), "owner")


@app.get("/api/projects/{project_id}")
def get_project(project_id: str, user: User) -> dict:
    with db() as connection:
        project, role = project_access(connection, project_id, user)
        return {**project_dict(project, role), "graph": project_snapshot(connection, project_id)}


@app.patch("/api/projects/{project_id}")
def patch_project(project_id: str, payload: ProjectPatch, user: User) -> dict:
    with db(write=True) as connection:
        _, role = project_access(connection, project_id, user, "owner")
        row = connection.execute(
            """UPDATE projects SET name=coalesce(?,name), archived=coalesce(?,archived), updated_at=?
               WHERE id=? RETURNING *""",
            (payload.name, payload.archived, now(), project_id),
        ).fetchone()
        return project_dict(row, role)


@app.get("/api/projects/{project_id}/shares")
def shares(project_id: str, user: User) -> list[dict]:
    with db() as connection:
        project_access(connection, project_id, user, "shares")
        return [
            {**dict(row), "disabled": bool(row["disabled"])}
            for row in connection.execute(
                """SELECT s.user_id,u.username,s.role,u.disabled FROM project_shares s
                   JOIN users u ON u.id=s.user_id WHERE s.project_id=? ORDER BY u.username""",
                (project_id,),
            )
        ]


@app.put("/api/projects/{project_id}/shares")
def share(project_id: str, payload: ShareIn, user: Root) -> dict:
    with db(write=True) as connection:
        project, _ = project_access(connection, project_id, user, "shares")
        target = connection.execute("SELECT username,disabled FROM users WHERE id=?", (payload.user_id,)).fetchone()
        if target is None:
            raise HTTPException(404, "User not found")
        if target["disabled"] or payload.user_id == project["owner_id"]:
            raise HTTPException(400, "Choose an enabled user other than the owner")
        connection.execute(
            """INSERT INTO project_shares VALUES(?,?,?)
               ON CONFLICT(project_id,user_id) DO UPDATE SET role=excluded.role""",
            (project_id, payload.user_id, payload.role),
        )
        return {**payload.model_dump(), "username": target["username"]}


@app.delete("/api/projects/{project_id}/shares/{user_id}")
def unshare(project_id: str, user_id: str, user: Root) -> dict:
    with db(write=True) as connection:
        project_access(connection, project_id, user, "shares")
        connection.execute("DELETE FROM project_shares WHERE project_id=? AND user_id=?", (project_id, user_id))
        return {"ok": True}


@app.get("/api/papers/search")
def search(
    user: User,
    q: Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=500)],
    page: int = Query(1, ge=1, le=50),
) -> dict:
    records, more, warnings = provider.search(q, page)
    with db(write=True) as connection:
        _session_user(connection, user["credential"])
        stored = {}
        for paper in records:
            if paper.get("id"):
                result = store_paper(connection, paper)
                stored[result["id"]] = result
        # A later provider record can link two earlier records on the same page.
        papers = [paper for paper_id, paper in stored.items() if canonical_id(connection, paper_id) == paper_id]
        return {"papers": papers, "page": page, "has_more": bool(more and page < 50), "warnings": warnings}


@app.get("/api/projects/{project_id}/graph")
def graph(project_id: str, user: User) -> dict:
    with db() as connection:
        project_access(connection, project_id, user)
        return project_snapshot(connection, project_id)


def touch_project(connection: sqlite3.Connection, project_id: str) -> None:
    connection.execute("UPDATE projects SET updated_at=? WHERE id=?", (now(), project_id))


def _project_size(connection: sqlite3.Connection, project_id: str) -> int:
    return connection.execute("SELECT count(*) FROM project_papers WHERE project_id=?", (project_id,)).fetchone()[0]


def _set_seed(connection: sqlite3.Connection, project_id: str, paper_id: str, membership: bool) -> None:
    paper_id = canonical_id(connection, paper_id)
    if membership:
        if connection.execute("SELECT 1 FROM papers WHERE id=?", (paper_id,)).fetchone() is None:
            raise HTTPException(404, "Paper not found. Search for it first.")
        if (
            load_project_paper(connection, project_id, paper_id) is None
            and _project_size(connection, project_id) >= PROJECT_LIMIT
        ):
            raise HTTPException(409, f"This graph has reached its {PROJECT_LIMIT}-paper limit")
        connection.execute(
            """INSERT INTO project_papers VALUES(?,?,1)
               ON CONFLICT(project_id,paper_id) DO UPDATE SET seed=1""",
            (project_id, paper_id),
        )
    else:
        connection.execute("UPDATE project_papers SET seed=0 WHERE project_id=? AND paper_id=?", (project_id, paper_id))
    touch_project(connection, project_id)


@app.post("/api/projects/{project_id}/seeds")
def add_seed(project_id: str, payload: SeedIn, user: User) -> dict:
    with db(write=True) as connection:
        project_access(connection, project_id, user, "graph")
        _set_seed(connection, project_id, payload.paper_id, True)
        return project_snapshot(connection, project_id)


@app.delete("/api/projects/{project_id}/seeds/{paper_id}")
def remove_seed(project_id: str, paper_id: str, user: User) -> dict:
    with db(write=True) as connection:
        project_access(connection, project_id, user, "graph")
        _set_seed(connection, project_id, paper_id, False)
        return project_snapshot(connection, project_id)


@app.delete("/api/projects/{project_id}/papers/{paper_id}")
def remove_paper(project_id: str, paper_id: str, user: User) -> dict:
    with db(write=True) as connection:
        project_access(connection, project_id, user, "graph")
        connection.execute(
            "DELETE FROM project_papers WHERE project_id=? AND paper_id=?",
            (project_id, canonical_id(connection, paper_id)),
        )
        touch_project(connection, project_id)
        return project_snapshot(connection, project_id)


def _page(connection: sqlite3.Connection, key: tuple) -> tuple[int, bool]:
    row = connection.execute(
        """SELECT next_page,has_more FROM expansion_pages
           WHERE project_id=? AND paper_id=? AND direction=? AND batch_size=?""",
        key,
    ).fetchone()
    return (row["next_page"], bool(row["has_more"])) if row else (1, True)


def _retry_page(connection: sqlite3.Connection, key: tuple) -> sqlite3.Row | None:
    return connection.execute(
        """SELECT page,attempts,retry_after FROM expansion_retries
           WHERE project_id=? AND paper_id=? AND direction=? AND batch_size=?
           ORDER BY retry_after,page LIMIT 1""",
        key,
    ).fetchone()


def _save_retry(connection: sqlite3.Connection, key: tuple, page: int, attempts: int) -> None:
    if attempts >= 3:
        connection.execute(
            """DELETE FROM expansion_retries WHERE project_id=? AND paper_id=? AND direction=? AND batch_size=?
               AND page=?""",
            (*key, page),
        )
        return
    connection.execute(
        """INSERT INTO expansion_retries VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(project_id,paper_id,direction,batch_size,page)
           DO UPDATE SET attempts=excluded.attempts,retry_after=excluded.retry_after""",
        (*key, page, attempts, time.time() + 20 * 3**attempts),
    )
    connection.execute(
        """DELETE FROM expansion_retries WHERE project_id=? AND paper_id=? AND direction=? AND batch_size=?
           AND page NOT IN (SELECT page FROM expansion_retries
                            WHERE project_id=? AND paper_id=? AND direction=? AND batch_size=?
                            ORDER BY retry_after,page LIMIT 12)""",
        (*key, *key),
    )


def _is_retryable(warnings: list[str]) -> bool:
    return any("rate limit" in warning.lower() or "temporarily unavailable" in warning.lower() for warning in warnings)


def _expansion_response(
    connection: sqlite3.Connection,
    project_id: str,
    paper_id: str,
    direction: Direction,
    page: int,
    has_more: bool,
    added: int,
    warnings: list[str],
) -> dict:
    graph = project_snapshot(connection, project_id)
    graph["warnings"] = warnings
    graph["expansion"] = {
        "paper_id": paper_id,
        "direction": direction,
        "page": page,
        "has_more": has_more,
        "added": added,
    }
    return graph


@app.post("/api/projects/{project_id}/expand")
def expand(project_id: str, payload: ExpandIn, user: User) -> dict:
    with db() as connection:
        project_access(connection, project_id, user, "graph")
        paper_id = payload.paper_id
        if paper_id is None:
            first_seed = connection.execute(
                "SELECT paper_id FROM project_papers WHERE project_id=? AND seed=1 ORDER BY rowid LIMIT 1",
                (project_id,),
            ).fetchone()
            if first_seed is None:
                raise HTTPException(400, "Add a seed paper first")
            paper_id = first_seed["paper_id"]
        source = load_project_paper(connection, project_id, paper_id)
        if source is None:
            raise HTTPException(404, "Paper not found in project")
        key = (project_id, source["id"], payload.direction, payload.limit)
        page, has_more = _page(connection, key)
        queued = _retry_page(connection, key)
        replay = queued if queued and queued["retry_after"] <= time.time() else None
        if replay:
            page = replay["page"]
        elif not has_more:
            warnings = ["Some providers returned partial results. Try again shortly."] if queued else []
            return _expansion_response(
                connection, project_id, source["id"], payload.direction, page - 1, bool(queued), 0, warnings
            )

    records, provider_more, warnings = provider.expand(source, payload.limit, payload.direction, page=page)
    with db(write=True) as connection:
        project_access(connection, project_id, user, "graph")
        source = load_project_paper(connection, project_id, source["id"])
        if source is None:
            raise HTTPException(409, "The source paper was removed during expansion")
        key = (project_id, source["id"], payload.direction, payload.limit)
        current_page, has_more = _page(connection, key)
        if replay:
            queued = _retry_page(connection, key)
            still_current = queued and queued["page"] == page and queued["attempts"] == replay["attempts"]
        else:
            still_current = current_page == page and has_more
        if not still_current:
            return _expansion_response(
                connection,
                project_id,
                source["id"],
                payload.direction,
                current_page - 1,
                has_more or bool(_retry_page(connection, key)),
                0,
                [],
            )

        original_size = _project_size(connection, project_id)
        capped = False
        for item in records:
            source_id = canonical_id(connection, source["id"])
            child_id = store_paper(connection, item["paper"])["id"]
            source_id = canonical_id(connection, source_id)
            if child_id == source_id:
                continue
            if (
                _project_size(connection, project_id) >= PROJECT_LIMIT
                and load_project_paper(connection, project_id, child_id) is None
            ):
                capped = True
                continue
            connection.execute("INSERT OR IGNORE INTO project_papers VALUES(?,?,0)", (project_id, child_id))
            if item["direction"] == "citations":
                endpoints = (child_id, source_id)
            else:
                endpoints = (source_id, child_id)
            kind = "related" if item["direction"] == "related" else "citation"
            if kind == "related":
                endpoints = tuple(sorted(endpoints))
            put_edge(
                connection,
                project_id,
                {
                    "source": endpoints[0],
                    "target": endpoints[1],
                    "kind": kind,
                    "providers": [item["provider"]],
                    "contexts": unique(item.get("contexts") or [])[:25],
                },
            )

        if capped:
            warnings = [*warnings, f"This graph has reached its {PROJECT_LIMIT}-paper limit"]
        added = max(0, _project_size(connection, project_id) - original_size)
        retryable = _is_retryable(warnings)
        no_data_failure = not records and retryable
        source_id = canonical_id(connection, source["id"])
        key = (project_id, source_id, payload.direction, payload.limit)
        if replay and not capped:
            _save_retry(connection, key, page, replay["attempts"] + 1 if retryable else 3)
            # A recovering source may have further pages even if the healthy sources previously finished.
            if not has_more and provider_more and page == current_page - 1:
                connection.execute(
                    """UPDATE expansion_pages SET has_more=1
                       WHERE project_id=? AND paper_id=? AND direction=? AND batch_size=?""",
                    key,
                )
        elif not capped and not no_data_failure:
            connection.execute(
                """INSERT INTO expansion_pages VALUES(?,?,?,?,?,?)
                   ON CONFLICT(project_id,paper_id,direction,batch_size)
                   DO UPDATE SET next_page=excluded.next_page,has_more=excluded.has_more""",
                (project_id, source_id, payload.direction, payload.limit, page + 1, bool(provider_more)),
            )
            if retryable:
                _save_retry(connection, key, page, 0)
        if records:
            touch_project(connection, project_id)
        _, forward_more = _page(connection, key)
        pending = bool(_retry_page(connection, key))
        return _expansion_response(
            connection,
            project_id,
            source_id,
            payload.direction,
            page,
            not capped and (forward_more or pending),
            added,
            warnings,
        )


def _related_papers(graph: dict, paper_id: str) -> dict:
    papers = {paper["id"]: paper for paper in graph["papers"]}
    related = {"references": [], "citing": [], "related": []}
    for edge in graph["edges"]:
        if paper_id not in (edge["source"], edge["target"]):
            continue
        outgoing = edge["source"] == paper_id
        other = edge["target"] if outgoing else edge["source"]
        category = "related" if edge["kind"] == "related" else "references" if outgoing else "citing"
        related[category].append(papers[other])
    return related


@app.get("/api/projects/{project_id}/papers/{paper_id}")
def paper_detail(project_id: str, paper_id: str, user: User) -> dict:
    with db() as connection:
        project_access(connection, project_id, user)
        paper = load_project_paper(connection, project_id, paper_id)
        if paper is None:
            raise HTTPException(404, "Paper not found in project")
    enriched, warnings = provider.enrich(paper)
    with db() as connection:
        project_access(connection, project_id, user)
        current = load_project_paper(connection, project_id, paper_id)
        if current is None:
            raise HTTPException(404, "Paper not found in project")
        graph = project_snapshot(connection, project_id)
        metadata = {**merge_papers(enriched, current), "id": current["id"]}
        return {**metadata, **_related_papers(graph, current["id"]), "warnings": warnings}


@app.get("/api/projects/{project_id}/export")
def export_project(project_id: str, user: User, format: Literal["json", "csv", "bibtex"] = "json") -> Response:
    with db() as connection:
        project, role = project_access(connection, project_id, user)
        body, media, extension = render_export(
            project_dict(project, role), project_snapshot(connection, project_id), format
        )
    filename = f"paperloom-{project_id}.{extension}"
    return PlainTextResponse(
        body, media_type=media, headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )
