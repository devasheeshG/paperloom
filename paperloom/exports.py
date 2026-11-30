"""Project exports for interchange, spreadsheets and reference managers."""

from __future__ import annotations

import csv
import io
import re

from .db import jdump

CSV_FIELDS = (
    "id",
    "title",
    "authors",
    "year",
    "venue",
    "doi",
    "arxiv",
    "pmid",
    "openalex",
    "semantic_scholar",
    "citation_count",
    "citation_counts_by_provider",
    "seed",
    "locations",
)


def _csv_value(value: str | int | None) -> str | int | None:
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


def _bib_value(value: str) -> str:
    special = {
        "\\": r"\textbackslash{}",
        "{": r"\{",
        "}": r"\}",
        "&": r"\&",
        "%": r"\%",
        "#": r"\#",
        "_": r"\_",
        "$": r"\$",
    }
    return "".join(special.get(character, character) for character in " ".join(value.split()))


def render_export(project: dict, graph: dict, format: str) -> tuple[str, str, str]:
    if format == "json":
        return jdump({"project": project, **graph}), "application/json", "json"
    if format == "csv":
        output = io.StringIO(newline="")
        writer = csv.writer(output)
        writer.writerow(CSV_FIELDS)
        for paper in graph["papers"]:
            record = {
                **paper,
                **paper["identifiers"],
                "authors": "; ".join(paper["authors"]),
                "citation_counts_by_provider": jdump(paper["citations"]),
                "seed": "yes" if paper["id"] in graph["seeds"] else "no",
                "locations": jdump(paper["locations"]),
            }
            writer.writerow([_csv_value(record.get(field)) for field in CSV_FIELDS])
        return output.getvalue(), "text/csv", "csv"

    entries = []
    for paper in graph["papers"]:
        key = re.sub(r"[^a-zA-Z0-9_-]", "_", paper["id"])
        fields = {
            "title": paper["title"],
            "author": " and ".join(paper["authors"]),
            "year": str(paper["year"] or ""),
            "journal": paper["venue"],
            "doi": paper["identifiers"].get("doi"),
            "eprint": paper["identifiers"].get("arxiv"),
            "url": next((location["url"] for location in paper["locations"] if location["url"]), None),
        }
        data = ",\n".join(f"  {name} = {{{_bib_value(value)}}}" for name, value in fields.items() if value)
        entries.append(f"@article{{{key},\n{data}\n}}")
    return "\n\n".join(entries) + ("\n" if entries else ""), "application/x-bibtex", "bib"
