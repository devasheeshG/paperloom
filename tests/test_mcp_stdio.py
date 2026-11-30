"""Smoke test the real MCP stdio handshake and authenticated API call."""

from __future__ import annotations

import asyncio
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from typing import ClassVar

import pytest

pytest.importorskip("mcp")
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


class ApiHandler(BaseHTTPRequestHandler):
    responses: ClassVar = {
        "/api/projects": (200, "application/json", b'[{"id":"p1","name":"Graph","role":"owner"}]'),
        "/api/projects/p1/export?format=json": (200, "application/json", b'{"papers":[{"title":"Graph"}]}'),
        "/api/projects/p1/export?format=csv": (200, "text/csv", b"title,year\r\nGraph,2025\r\n"),
        "/api/projects/p1/export?format=bibtex": (200, "application/x-bibtex", b"@article{graph,title={Graph}}\n"),
        "/api/projects/other/graph": (403, "application/json", b'{"detail":"You do not have access to this project"}'),
    }

    def do_GET(self):
        if self.headers.get("Authorization") != "Bearer stdio-test-token":
            self.send_error(401)
            return
        if self.path not in self.responses:
            self.send_error(404)
            return
        status, content_type, body = self.responses[self.path]
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        return


def test_stdio_tools_list_and_call():
    api = ThreadingHTTPServer(("127.0.0.1", 0), ApiHandler)
    thread = Thread(target=api.serve_forever, daemon=True)
    thread.start()
    env = {
        "PAPERLOOM_API_URL": f"http://127.0.0.1:{api.server_port}",
        "PAPERLOOM_TOKEN": "stdio-test-token",
    }
    server = StdioServerParameters(
        command=sys.executable,
        args=[str(Path(__file__).parents[1] / "mcp_server.py")],
        env=env,
    )

    async def exercise():
        async with stdio_client(server) as (read, write), ClientSession(read, write) as session:
            await session.initialize()
            tools = await session.list_tools()
            names = {tool.name for tool in tools.tools}
            assert {"list_projects", "get_graph", "export_project"} <= names
            result = await session.call_tool("list_projects", {})
            assert result.isError is False
            assert "Graph" in result.content[0].text

            for format, contents in [("json", "Graph"), ("csv", "title,year"), ("bibtex", "@article{graph")]:
                result = await session.call_tool("export_project", {"project_id": "p1", "format": format})
                assert result.isError is False
                assert contents in result.content[0].text

            denied = await session.call_tool("get_graph", {"project_id": "other"})
            assert denied.isError is True
            assert "403" in denied.content[0].text

    try:
        asyncio.run(asyncio.wait_for(exercise(), timeout=20))
    finally:
        api.shutdown()
        thread.join()
        api.server_close()
