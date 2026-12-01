"""Worker liveness and admission state for the UI (table `worker_status`).

Best effort: the row only explains why queued work does not start. It never decides
anything about the queue, so a failed write is logged by the caller and ignored.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Sequence
from datetime import datetime

from studio_worker.jobs.db import iso, later, utcnow


def report_worker(
    conn: sqlite3.Connection,
    *,
    worker_id: str,
    reasons: Sequence[str],
    stale_seconds: float,
    now: datetime | None = None,
) -> None:
    """Upsert this worker's admission state; `changed_at` moves only when it changes."""
    moment = now or utcnow()
    stamp = iso(moment)
    conn.execute(
        "INSERT INTO worker_status (worker_id, admission, reasons_json, seen_at, stale_after, "
        "changed_at) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT (worker_id) DO UPDATE SET "
        "changed_at = CASE WHEN worker_status.admission IS excluded.admission "
        "AND worker_status.reasons_json IS excluded.reasons_json "
        "THEN worker_status.changed_at ELSE excluded.changed_at END, "
        "admission = excluded.admission, reasons_json = excluded.reasons_json, "
        "seen_at = excluded.seen_at, stale_after = excluded.stale_after",
        (
            worker_id,
            "paused" if reasons else "open",
            json.dumps(list(reasons)),
            stamp,
            later(moment, stale_seconds),
            stamp,
        ),
    )


def touch_worker(
    conn: sqlite3.Connection,
    *,
    worker_id: str,
    stale_seconds: float,
    now: datetime | None = None,
) -> None:
    """Keep the row fresh while a stage runs (the main loop is busy then)."""
    moment = now or utcnow()
    conn.execute(
        "UPDATE worker_status SET seen_at = ?, stale_after = ? WHERE worker_id = ?",
        (iso(moment), later(moment, stale_seconds), worker_id),
    )
