"""Expose the authenticated Paperloom API to tools over MCP stdio."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

if TYPE_CHECKING:
    from mcp.server.fastmcp import FastMCP


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Redirects must never forward the configured session token.
        return None


@dataclass
class PaperloomClient:
    base_url: str = field(default_factory=lambda: os.getenv("PAPERLOOM_API_URL", "http://127.0.0.1:8000"))
    token: str = field(default_factory=lambda: os.getenv("PAPERLOOM_TOKEN", ""), repr=False)

    def request(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        query: dict[str, str | int] | None = None,
    ) -> Any:
        if not self.token.strip():
            raise RuntimeError("Set PAPERLOOM_TOKEN to a Paperloom session token before calling tools.")
        url = f"{self.base_url.rstrip('/')}/api{path}"
        if query:
            url += f"?{urlencode(query)}"
        body = None if payload is None else json.dumps(payload).encode()
        headers = {
            "Accept": "application/json, text/csv, application/x-bibtex",
            "Authorization": f"Bearer {self.token}",
        }
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = Request(url, data=body, headers=headers, method=method)
        try:
            with build_opener(NoRedirect()).open(request, timeout=60) as response:
                data = response.read().decode("utf-8")
                content_type = response.headers.get_content_type()
                return json.loads(data) if content_type == "application/json" and data else data
        except HTTPError as error:
            try:
                detail = json.loads(error.read()).get("detail", error.reason)
            except (ValueError, AttributeError):
                detail = error.reason
            raise RuntimeError(f"Paperloom API rejected the request ({error.code}) — {detail}") from error
        except (URLError, TimeoutError) as error:
            raise RuntimeError(f"Could not reach the Paperloom API at {self.base_url}.") from error


client = PaperloomClient()


def _path_segment(value: str) -> str:
    if not value or value in {".", ".."} or value.startswith("/"):
        raise ValueError("Expected a Paperloom identifier.")
    return quote(value, safe="")


def _project_path(project_id: str) -> str:
    return f"/projects/{_path_segment(project_id)}"


def list_projects() -> list[dict[str, Any]]:
    """List owned and shared projects visible to the authenticated user."""
    return client.request("GET", "/projects")


def create_project(name: str) -> dict[str, Any]:
    """Create a project in the authenticated user's workspace."""
    if not name.strip():
        raise ValueError("Project name is required.")
    return client.request("POST", "/projects", {"name": name.strip()})


def get_project(project_id: str) -> dict[str, Any]:
    """Read a visible project's title, ownership, and archive state."""
    return client.request("GET", _project_path(project_id))


def update_project(project_id: str, name: str | None = None, archived: bool | None = None) -> dict[str, Any]:
    """Rename, archive, or restore a project when the caller has permission."""
    payload: dict[str, str | bool] = {}
    if name is not None:
        if not name.strip():
            raise ValueError("Project name is required.")
        payload["name"] = name.strip()
    if archived is not None:
        payload["archived"] = archived
    if not payload:
        raise ValueError("Provide a project name or archive state.")
    return client.request("PATCH", _project_path(project_id), payload)


def list_shares(project_id: str) -> list[dict[str, Any]]:
    """List explicit project shares when the caller has permission."""
    return client.request("GET", f"{_project_path(project_id)}/shares")


def share_project(project_id: str, user_id: str, role: Literal["viewer", "editor"] = "viewer") -> dict[str, Any]:
    """Set an existing user's project share to viewer or editor."""
    return client.request("PUT", f"{_project_path(project_id)}/shares", {"user_id": user_id, "role": role})


def remove_share(project_id: str, user_id: str) -> dict[str, Any]:
    """Revoke an existing user's explicit project share."""
    return client.request("DELETE", f"{_project_path(project_id)}/shares/{_path_segment(user_id)}")


def search_papers(query: str, page: int = 1) -> dict[str, Any]:
    """Search scholarly providers by title, keywords, DOI, or a short description."""
    return client.request("GET", "/papers/search", query={"q": query.strip(), "page": page})


def add_seed(project_id: str, paper_id: str) -> dict[str, Any]:
    """Add a paper from search results to a project as a seed."""
    return client.request("POST", f"{_project_path(project_id)}/seeds", {"paper_id": paper_id})


def remove_seed(project_id: str, paper_id: str) -> dict[str, Any]:
    """Remove the seed designation from a paper in a project."""
    return client.request("DELETE", f"{_project_path(project_id)}/seeds/{_path_segment(paper_id)}")


def remove_paper(project_id: str, paper_id: str) -> dict[str, Any]:
    """Remove a saved paper and its incident edges from one project."""
    return client.request("DELETE", f"{_project_path(project_id)}/papers/{_path_segment(paper_id)}")


def get_graph(project_id: str) -> dict[str, Any]:
    """Read a project's saved papers, seeds, and directed citation edges."""
    return client.request("GET", f"{_project_path(project_id)}/graph")


def expand_graph(
    project_id: str,
    paper_id: str | None = None,
    direction: Literal["both", "references", "citations", "related"] = "both",
    limit: int = 12,
) -> dict[str, Any]:
    """Save the next bounded page of neighbors for a project paper or its seeds."""
    payload: dict[str, str | int] = {"direction": direction, "limit": limit}
    if paper_id is not None:
        payload["paper_id"] = paper_id
    return client.request("POST", f"{_project_path(project_id)}/expand", payload)


def get_paper(project_id: str, paper_id: str) -> dict[str, Any]:
    """Read a project paper's identifiers, versions, locations, counts, and citation relationships."""
    return client.request("GET", f"{_project_path(project_id)}/papers/{_path_segment(paper_id)}")


def get_references(project_id: str, paper_id: str) -> dict[str, Any]:
    """Read the outgoing references recorded for a paper in a project."""
    paper = get_paper(project_id, paper_id)
    return {"paper_id": paper_id, "references": paper.get("references", [])}


def get_citations(project_id: str, paper_id: str) -> dict[str, Any]:
    """Read the incoming citations recorded for a paper in a project."""
    paper = get_paper(project_id, paper_id)
    return {"paper_id": paper_id, "citing": paper.get("citing", [])}


def export_project(
    project_id: str,
    format: Literal["json", "csv", "bibtex"] = "json",
) -> dict[str, Any] | str:
    """Return one visible project's export as JSON, CSV, or BibTeX."""
    if format not in {"json", "csv", "bibtex"}:
        raise ValueError("Use json, csv, or bibtex export format.")
    return client.request("GET", f"{_project_path(project_id)}/export", query={"format": format})


_TOOL_FUNCTIONS = (
    list_projects,
    create_project,
    get_project,
    update_project,
    list_shares,
    share_project,
    remove_share,
    search_papers,
    add_seed,
    remove_seed,
    remove_paper,
    get_graph,
    expand_graph,
    get_paper,
    get_references,
    get_citations,
    export_project,
)

# Keep a simple introspection map for constrained clients and unit tests. The
# FastMCP SDK derives the complete JSON schema from the typed signatures.
TOOLS = {tool.__name__: (tool, {}) for tool in _TOOL_FUNCTIONS}


def build_server() -> FastMCP:
    from mcp.server.fastmcp import FastMCP

    server = FastMCP("Paperloom")
    for tool, _schema in TOOLS.values():
        server.tool()(tool)
    return server


try:
    mcp = build_server()
except (ImportError, ModuleNotFoundError):  # Optional dependency is installed in MCP deployments.
    mcp = None
server = mcp


def main() -> None:
    build_server().run(transport="stdio")


if __name__ == "__main__":
    main()
