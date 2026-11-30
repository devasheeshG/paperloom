"""Same-origin ASGI entry point for the production frontend build."""

from pathlib import Path

from fastapi.staticfiles import StaticFiles

from .main import app

DIST = Path(__file__).resolve().parents[1] / "frontend" / "dist"
if not (DIST / "index.html").is_file():
    raise RuntimeError("Build the frontend with npm --prefix frontend run build before starting paperloom.web.")

app.mount("/", StaticFiles(directory=DIST, html=True), name="frontend")
