"""Storage for canonical paper records and per-project graphs."""

from __future__ import annotations

import sqlite3

from .bibliography import IDENTIFIER_ORDER, identifiers, merge_papers, metadata_key, same_paper, unique
from .db import jdump, jload
from .security import now


def canonical_id(connection: sqlite3.Connection, paper_id: str) -> str:
    redirect = connection.execute("SELECT paper_id FROM paper_redirects WHERE old_id=?", (paper_id,)).fetchone()
    return redirect["paper_id"] if redirect else paper_id


def project_snapshot(connection: sqlite3.Connection, project_id: str) -> dict:
    papers = connection.execute(
        """
        SELECT pp.paper_id, pp.seed, p.payload
        FROM project_papers pp JOIN papers p ON p.id = pp.paper_id
        WHERE pp.project_id=? ORDER BY pp.seed DESC, pp.rowid
        """,
        (project_id,),
    ).fetchall()
    edges = connection.execute("SELECT payload FROM edges WHERE project_id=? ORDER BY rowid", (project_id,))
    return {
        "papers": [jload(row["payload"]) for row in papers],
        "edges": [jload(row["payload"]) for row in edges],
        "seeds": [row["paper_id"] for row in papers if row["seed"]],
        "warnings": [],
    }


def load_project_paper(connection: sqlite3.Connection, project_id: str, paper_id: str) -> dict | None:
    row = connection.execute(
        """
        SELECT p.payload FROM project_papers pp JOIN papers p ON p.id=pp.paper_id
        WHERE pp.project_id=? AND pp.paper_id=?
        """,
        (project_id, canonical_id(connection, paper_id)),
    ).fetchone()
    return jload(row["payload"]) if row else None


def put_edge(connection: sqlite3.Connection, project_id: str, edge: dict) -> None:
    if edge["source"] == edge["target"]:
        return
    key = (project_id, edge["source"], edge["target"], edge["kind"])
    existing = connection.execute(
        "SELECT payload FROM edges WHERE project_id=? AND source_id=? AND target_id=? AND kind=?", key
    ).fetchone()
    if existing:
        previous = jload(existing["payload"])
        edge = {
            **edge,
            "providers": unique(previous["providers"] + edge["providers"]),
            "contexts": unique(previous["contexts"] + edge["contexts"])[:25],
        }
    connection.execute(
        """INSERT INTO edges(project_id,source_id,target_id,kind,payload)
           VALUES(?,?,?,?,?) ON CONFLICT(project_id,source_id,target_id,kind)
           DO UPDATE SET payload=excluded.payload""",
        (*key, jdump(edge)),
    )


def _aliases(paper: dict) -> dict[str, str]:
    ids = identifiers(paper)
    normalized = metadata_key(paper)
    if normalized:
        ids["metadata"] = normalized
    return ids


def _matching_papers(connection: sqlite3.Connection, paper: dict) -> list[dict]:
    aliases = _aliases(paper)
    matches = {}
    for kind in (*IDENTIFIER_ORDER, "metadata"):
        if kind not in aliases:
            continue
        rows = connection.execute(
            """SELECT p.id,p.payload FROM paper_aliases a JOIN papers p ON p.id=a.paper_id
               WHERE a.kind=? AND a.value=? ORDER BY p.rowid""",
            (kind, aliases[kind]),
        )
        for row in rows:
            candidate = jload(row["payload"])
            if same_paper(candidate, paper):
                matches[row["id"]] = candidate
    return list(matches.values())


def _consolidate(connection: sqlite3.Connection, obsolete: str, canonical: str) -> None:
    connection.execute(
        """INSERT INTO project_papers(project_id,paper_id,seed)
           SELECT project_id,?,seed FROM project_papers WHERE paper_id=?
           ON CONFLICT(project_id,paper_id) DO UPDATE SET seed=max(seed,excluded.seed)""",
        (canonical, obsolete),
    )
    edges = connection.execute(
        "SELECT project_id,payload FROM edges WHERE source_id=? OR target_id=?", (obsolete, obsolete)
    ).fetchall()
    for row in edges:
        edge = jload(row["payload"])
        for endpoint in ("source", "target"):
            if edge[endpoint] == obsolete:
                edge[endpoint] = canonical
        put_edge(connection, row["project_id"], edge)
    connection.execute(
        """INSERT INTO expansion_pages(project_id,paper_id,direction,batch_size,next_page,has_more)
           SELECT project_id,?,direction,batch_size,next_page,has_more FROM expansion_pages WHERE paper_id=?
           ON CONFLICT(project_id,paper_id,direction,batch_size) DO NOTHING""",
        (canonical, obsolete),
    )
    connection.execute(
        """INSERT INTO expansion_retries(project_id,paper_id,direction,batch_size,page,attempts,retry_after)
           SELECT project_id,?,direction,batch_size,page,attempts,retry_after FROM expansion_retries WHERE paper_id=?
           ON CONFLICT(project_id,paper_id,direction,batch_size,page) DO NOTHING""",
        (canonical, obsolete),
    )
    connection.execute(
        "INSERT OR IGNORE INTO paper_aliases SELECT kind,value,? FROM paper_aliases WHERE paper_id=?",
        (canonical, obsolete),
    )
    connection.execute("UPDATE paper_redirects SET paper_id=? WHERE paper_id=?", (canonical, obsolete))
    connection.execute("INSERT INTO paper_redirects VALUES(?,?)", (obsolete, canonical))
    connection.execute("DELETE FROM papers WHERE id=?", (obsolete,))


def store_paper(connection: sqlite3.Connection, paper: dict) -> dict:
    matches = _matching_papers(connection, paper)
    candidate_id = paper["id"]
    previous = matches[0] if matches else None
    paper = merge_papers(paper, previous) if previous else dict(paper)
    paper["id"] = previous["id"] if previous else candidate_id
    for duplicate in matches[1:]:
        if same_paper(paper, duplicate):
            paper = {**merge_papers(paper, duplicate), "id": paper["id"]}
            _consolidate(connection, duplicate["id"], paper["id"])
    connection.execute(
        """INSERT INTO papers(id,payload,updated_at) VALUES(?,?,?)
           ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,updated_at=excluded.updated_at""",
        (paper["id"], jdump(paper), now()),
    )
    connection.executemany(
        "INSERT OR IGNORE INTO paper_aliases(kind,value,paper_id) VALUES(?,?,?)",
        [(kind, value, paper["id"]) for kind, value in _aliases(paper).items()],
    )
    if candidate_id != paper["id"]:
        connection.execute("INSERT OR IGNORE INTO paper_redirects VALUES(?,?)", (candidate_id, paper["id"]))
    return paper
