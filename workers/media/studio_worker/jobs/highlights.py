"""Reel candidates shared with the web app (table `highlights`, migration 0004).

The worker replaces the rows when it renders previews; organizers change `selected`
during review; the reels stage reads the selection back.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

from studio_worker.jobs.db import iso, utcnow
from studio_worker.jobs.queue import _immediate


def store_candidates(
    conn: sqlite3.Connection,
    recording_id: str,
    candidates: Sequence[Mapping[str, Any]],
    preview_keys: Mapping[str, str],
    now: datetime | None = None,
    *,
    playback_ranges: Mapping[str, list[dict[str, Any]]] | None = None,
) -> None:
    """Replace the recording's candidates; `selected` starts from the AI's proposal."""
    stamp = iso(now or utcnow())
    with _immediate(conn):
        conn.execute("DELETE FROM highlights WHERE recording_id = ?", (recording_id,))
        conn.executemany(
            "INSERT INTO highlights (recording_id, id, position, slug, title, hook, start, "
            '"end", selected, preview_key, updated_by, updated_at, '
            "segments_json, playback_segments_json) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)",
            [
                (
                    recording_id,
                    item["id"],
                    position,
                    item["slug"],
                    item["title"],
                    item["hook"],
                    float(item["start"]),
                    float(item["end"]),
                    1 if item.get("selected") else 0,
                    preview_keys.get(item["id"]),
                    stamp,
                    json.dumps(item.get("segments", [])),
                    json.dumps((playback_ranges or {}).get(item["id"], [])),
                )
                for position, item in enumerate(candidates)
            ],
        )


def selected_ids(conn: sqlite3.Connection, recording_id: str) -> set[str] | None:
    """IDs selected for reels, or None when the recording has no stored candidates."""
    rows = conn.execute(
        "SELECT id, selected FROM highlights WHERE recording_id = ?", (recording_id,)
    ).fetchall()
    if not rows:
        return None
    return {row["id"] for row in rows if row["selected"]}


def caption_signature(highlight: Mapping[str, Any]) -> str:
    spans = highlight.get("segments") or [{"start": highlight["start"], "end": highlight["end"]}]
    return hashlib.sha256(
        json.dumps([(s["start"], s["end"]) for s in spans], separators=(",", ":")).encode()
    ).hexdigest()


def caption_override(
    conn: sqlite3.Connection, recording_id: str, highlight: Mapping[str, Any]
) -> list[dict[str, Any]] | None:
    row = conn.execute(
        "SELECT cues_json FROM reel_captions WHERE recording_id = ? AND highlight_id = ? "
        "AND signature = ? AND edited_by IS NOT NULL",
        (recording_id, highlight["id"], caption_signature(highlight)),
    ).fetchone()
    return json.loads(row["cues_json"]) if row else None


def store_caption_track(
    conn: sqlite3.Connection,
    recording_id: str,
    highlight: Mapping[str, Any],
    cues: list[dict[str, Any]],
) -> None:
    with _immediate(conn):
        conn.execute(
            "INSERT INTO reel_captions (recording_id, highlight_id, signature, cues_json) "
            "VALUES (?, ?, ?, ?) ON CONFLICT(recording_id, highlight_id) DO UPDATE SET "
            "signature = excluded.signature, cues_json = excluded.cues_json, edited_by = NULL "
            "WHERE reel_captions.signature != excluded.signature "
            "OR reel_captions.edited_by IS NULL",
            (recording_id, highlight["id"], caption_signature(highlight), json.dumps(cues)),
        )
