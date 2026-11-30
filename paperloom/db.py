"""SQLite configuration and transaction boundaries for the application."""

from __future__ import annotations

import json
import os
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from dotenv import load_dotenv

load_dotenv()
DB_PATH = os.getenv("PAPERLOOM_DB_PATH", str(Path(__file__).resolve().parent.parent / "paperloom.db"))

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT COLLATE NOCASE UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    is_root INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_root ON users(is_root) WHERE is_root = 1;
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id),
    archived INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_id);
CREATE TABLE IF NOT EXISTS project_shares (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('viewer', 'editor')),
    PRIMARY KEY(project_id, user_id)
);
CREATE INDEX IF NOT EXISTS shares_user ON project_shares(user_id);
CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_aliases (
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    PRIMARY KEY(kind, value, paper_id)
);
CREATE INDEX IF NOT EXISTS aliases_paper ON paper_aliases(paper_id);
CREATE TABLE IF NOT EXISTS paper_redirects (
    old_id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS project_papers (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    seed INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(project_id, paper_id)
);
CREATE TABLE IF NOT EXISTS edges (
    project_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY(project_id, source_id, target_id, kind),
    FOREIGN KEY(project_id, source_id) REFERENCES project_papers(project_id, paper_id) ON DELETE CASCADE,
    FOREIGN KEY(project_id, target_id) REFERENCES project_papers(project_id, paper_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS edges_target ON edges(project_id, target_id);
CREATE TABLE IF NOT EXISTS expansion_pages (
    project_id TEXT NOT NULL,
    paper_id TEXT NOT NULL,
    direction TEXT NOT NULL,
    batch_size INTEGER NOT NULL,
    next_page INTEGER NOT NULL DEFAULT 1,
    has_more INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(project_id, paper_id, direction, batch_size),
    FOREIGN KEY(project_id, paper_id) REFERENCES project_papers(project_id, paper_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS expansion_retries (
    project_id TEXT NOT NULL,
    paper_id TEXT NOT NULL,
    direction TEXT NOT NULL,
    batch_size INTEGER NOT NULL,
    page INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    retry_after REAL NOT NULL,
    PRIMARY KEY(project_id, paper_id, direction, batch_size, page),
    FOREIGN KEY(project_id, paper_id) REFERENCES project_papers(project_id, paper_id) ON DELETE CASCADE
);
"""


def initialize() -> None:
    if DB_PATH != ":memory:":
        Path(DB_PATH).expanduser().resolve().parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(Path(DB_PATH).expanduser(), timeout=10)
    try:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.executescript(SCHEMA)
    finally:
        connection.close()


@contextmanager
def db(*, write: bool = False) -> Iterator[sqlite3.Connection]:
    connection = sqlite3.connect(Path(DB_PATH).expanduser() if DB_PATH != ":memory:" else DB_PATH, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    try:
        connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield connection
        connection.commit()
    except BaseException:
        connection.rollback()
        raise
    finally:
        connection.close()


def jdump(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def jload(value: str) -> Any:
    return json.loads(value)
