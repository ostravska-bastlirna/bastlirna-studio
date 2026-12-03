"""Apply reversible organizer cuts without changing the original AI highlights."""

from __future__ import annotations

import json
import math
import sqlite3
from collections.abc import Mapping
from typing import Any

from studio_worker.jobs.queue import _immediate
from studio_worker.runtime.stages import StageError


def source_signature(highlight: Mapping[str, Any]) -> str:
    source = highlight.get("segments") or [highlight]
    return "|".join(f"{p['start']:.6f}:{p['end']:.6f}" for p in source)


def apply_timeline(
    conn: sqlite3.Connection, recording_id: str, highlight: dict[str, Any]
) -> dict[str, Any]:
    row = conn.execute(
        "SELECT source_signature, segments_json FROM reel_timeline_edits "
        "WHERE recording_id = ? AND highlight_id = ?",
        (recording_id, highlight["id"]),
    ).fetchone()
    if row is None:
        return highlight
    if row["source_signature"] != source_signature(highlight):
        with _immediate(conn):
            conn.execute(
                "DELETE FROM reel_timeline_edits WHERE recording_id = ? AND highlight_id = ?",
                (recording_id, highlight["id"]),
            )
        return highlight
    original = highlight.get("segments") or [highlight]
    try:
        spans = json.loads(row["segments_json"])
        if not isinstance(spans, list) or not 1 <= len(spans) <= 100:
            raise ValueError
        total = 0.0
        previous = -1.0
        for part in spans:
            start, end = float(part["start"]), float(part["end"])
            if not math.isfinite(start) or not math.isfinite(end) or end - start < 1 / 30 - 1e-6:
                raise ValueError
            if start < previous or not any(
                p["start"] <= start and end <= p["end"] + 1 / 30 for p in original
            ):
                raise ValueError
            previous = end
            total += end - start
        if total < 0.5:
            raise ValueError
    except (ValueError, TypeError, KeyError) as error:
        raise StageError(
            "invalid_reel_timeline", "invalid reel timeline", retryable=False
        ) from error
    return {**highlight, "segments": spans}
