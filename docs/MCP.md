# Paperloom MCP server

The stdio server forwards operations to the FastAPI service with a Paperloom session token. Use a token for the user whose projects and permissions the agent should have. A viewer can read and export a shared project. Graph changes require an editor or owner, and managing shares requires the root owner.

## Install and authenticate

From the repository root, install the MCP extra and start the API using the [local setup instructions](../README.md#local-development).

```bash
uv sync --extra mcp
```

In the API docs at <http://127.0.0.1:8000/docs>, use `POST /api/auth/login` with the desired username and password. Save the returned `token` in your MCP client's secret or environment store as `PAPERLOOM_TOKEN`. Sessions expire after 14 days. Call `POST /api/auth/logout` with the same bearer token to revoke a session promptly.

Set `PAPERLOOM_API_URL` to the API origin, with no `/api` suffix. It defaults to `http://127.0.0.1:8000`. For a hosted instance, use its HTTPS origin. Launch from the repository root with the token already present in the process environment.

```bash
uv run --extra mcp python mcp_server.py
```

## Configure a client

For clients that use JSON to launch a stdio server, replace the absolute paths below. Provide `PAPERLOOM_TOKEN` through your client's secure environment settings or launch the client from an environment where the token is already set.

```json
{
  "mcpServers": {
    "paperloom": {
      "command": "/absolute/path/to/paper-loom/.venv/bin/python",
      "args": ["/absolute/path/to/paper-loom/mcp_server.py"],
      "env": {
        "PAPERLOOM_API_URL": "http://127.0.0.1:8000"
      }
    }
  }
}
```

## Tools

- `list_projects`, `create_project`, `get_project`, and `update_project` for project management
- `search_papers` for paginated scholarly search
- `add_seed`, `remove_seed`, and `remove_paper` for graph curation
- `get_graph` and `expand_graph` for reading and progressively growing a graph
- `get_paper`, `get_references`, and `get_citations` for metadata and graph relationships
- `list_shares`, `share_project`, and `remove_share` for the root owner's shares
- `export_project` for JSON, CSV, or BibTeX

Use a paper ID from `search_papers` with `add_seed`, then pass the project and paper IDs to `expand_graph` to save its neighbors. Paper detail and relationship tools read saved neighbors from the requested project. To grow the graph, call `expand_graph` again for the next batch.
