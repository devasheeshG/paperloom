# Paperloom

Paperloom is a research workspace for exploring citations. Search for papers, choose seeds, and expand references and citations in a graph arranged by publication year and citation count. Each project can be exported as JSON, CSV, or BibTeX.

## Local development

Install Python 3.11 or newer, `uv`, and Node.js 20 or newer. From the repository root, copy the configuration and set `PAPERLOOM_ROOT_PASSWORD` in `.env` to a unique password of at least eight characters before starting the API.

```bash
cp .env.example .env
uv sync
uv run uvicorn paperloom.main:app --reload
```

In another terminal, install the frontend dependencies and start Vite.

```bash
npm --prefix frontend ci
npm --prefix frontend run dev
```

Open <http://localhost:5173> and sign in using `PAPERLOOM_ROOT_USERNAME` and `PAPERLOOM_ROOT_PASSWORD`. The API runs at <http://127.0.0.1:8000>; Vite proxies API requests to it. Set `PAPERLOOM_API_ORIGIN` in the Vite process environment if the API is running elsewhere. Sign in to open the workspace. The root username can be an email address.

FastAPI creates the root user only when the database has no root account. After the first startup, sign in as root to create users, reset passwords, and disable or re-enable accounts. Update an existing root password in user management. Changes to the bootstrap variables apply when initializing a new database.

## Projects and permissions

Every user can create and manage projects in their own workspace. The root user can share projects they own with selected users. Viewers can read and export shared projects. Editors can also change seeds and expand or curate the graph. Only the owner can rename, archive, or restore a project. Archiving freezes graph edits until the owner restores the project. Archived projects can still be read and exported. A project holds up to 250 papers and adds provider results one bounded batch at a time.

## Providers and storage

| Environment variable | Purpose |
| --- | --- |
| `PAPERLOOM_DB_PATH` | SQLite file. Set to a persistent file path when deploying. |
| `OPENALEX_API_KEY` | OpenAlex bearer key. OpenAlex is the primary search and citation provider. Requests without a key are subject to any anonymous access and quota OpenAlex offers. |
| `SEMANTIC_SCHOLAR_API_KEY` | Enables Semantic Scholar search fallback, metadata enrichment, citation contexts, and related-paper recommendations. |
| `CROSSREF_MAILTO` | Optional contact for Crossref requests. Crossref supplies DOI metadata, version relationships, and available references. |
| `PAPERLOOM_OPENCITATIONS` / `OPENCITATIONS_ACCESS_TOKEN` | Set the flag to `true` or provide a token to use OpenCitations for supplementary DOI citation edges. |
| `PAPERLOOM_PROVIDER_CACHE_SECONDS` | In-memory provider response cache lifetime per API process. Default is 900 seconds. |

The API merges provider records using identifiers in priority order and retains citation counts by provider. It preserves citation direction, edge sources, and contexts when providers supply them. Abstracts, full-text locations, version links, and citation coverage depend on the providers. Requests that exhaust a provider's quota or receive partial results report warnings in the workspace.

## Production build

Build the frontend and point a TLS-terminating proxy at the same-origin ASGI application. Set `PAPERLOOM_SECURE_COOKIE=true` in the deployment environment so browsers send session cookies only over HTTPS.

```bash
uv sync --no-dev
npm --prefix frontend ci
npm --prefix frontend run build
uv run --no-dev uvicorn paperloom.web:app
```

## Tests and checks

```bash
uv run --extra mcp ruff check .
uv run --extra mcp pytest
npm --prefix frontend run lint
npm --prefix frontend run typecheck
npm --prefix frontend test
npm --prefix frontend run build
cd frontend
npx playwright install chromium
npm run test:e2e
```

The backend tests use temporary SQLite databases and provider fixtures. The MCP test exercises the official SDK over stdio. Playwright starts its own Vite server and exercises desktop and phone flows.

## MCP

The stdio bridge exposes project, search, paper, graph, seed, sharing, and export tools using the same access rules as the web application. See [MCP setup](docs/MCP.md) for installation, user-scoped tokens, and client configuration.

## Screenshots

The current interface is built around a quiet paper-toned workspace, a focused citation graph, and a compact layout settings sheet.

![Paperloom sign-in on desktop](docs/screenshots/login-desktop.png)

![Paperloom citation graph on desktop](docs/screenshots/workspace-desktop.png)

![Paperloom layout settings](docs/screenshots/layout-settings-desktop.png)

![Paperloom citation graph on mobile](docs/screenshots/workspace-mobile.png)
