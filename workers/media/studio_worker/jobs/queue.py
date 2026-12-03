"""Atomic stage claiming, leases, heartbeats and recovery.

Every mutation runs in `BEGIN IMMEDIATE`, which takes SQLite's write lock up front, so two
workers can never claim the same stage. A stage counts as done only when `complete()`
records it; files on disk prove nothing.
"""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime

from studio_worker.contracts.state_machine import (
    HUMAN_STAGES,
    RECORDING_TRANSITIONS,
    RENDER_PHASE_STAGES,
    STAGE_TRANSITIONS,
)
from studio_worker.jobs.db import iso, later, utcnow

ACTIVE_RECORDING_STATUSES = ("QUEUED", "PROCESSING", "RENDERING")
_MAX_MESSAGE = 4000


class LeaseLostError(RuntimeError):
    """The stage is no longer running under this worker's lease."""


class InvalidTransitionError(RuntimeError):
    """A state change that the shared state machine does not allow."""


@dataclass(frozen=True)
class Claim:
    stage_id: str
    recording_id: str
    name: str
    attempt: int
    lease_expires_at: str


@dataclass(frozen=True)
class Progress:
    completed: float
    total: float
    unit: str

    def to_json(self) -> str:
        return json.dumps({"completed": self.completed, "total": self.total, "unit": self.unit})


@contextmanager
def _immediate(conn: sqlite3.Connection) -> Iterator[None]:
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    conn.execute("COMMIT")


def _event(
    conn: sqlite3.Connection,
    recording_id: str,
    stage_name: str | None,
    level: str,
    message: str,
    now: datetime,
) -> None:
    conn.execute(
        "INSERT INTO recording_events (recording_id, stage_name, level, message, created_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (recording_id, stage_name, level, message[:_MAX_MESSAGE], iso(now)),
    )


def _check_stage(current: str, target: str) -> None:
    if target not in STAGE_TRANSITIONS[current]:
        raise InvalidTransitionError(f"stage cannot move from {current} to {target}")


def _set_recording_status(
    conn: sqlite3.Connection, recording_id: str, target: str, reason: str | None, now: datetime
) -> None:
    row = conn.execute("SELECT status FROM recordings WHERE id = ?", (recording_id,)).fetchone()
    current = str(row["status"])
    if current == target:
        return
    if target not in RECORDING_TRANSITIONS[current]:
        raise InvalidTransitionError(f"recording cannot move from {current} to {target}")
    conn.execute(
        "UPDATE recordings SET status = ?, status_reason = ?, updated_at = ?, "
        "revision = revision + 1 WHERE id = ?",
        (target, reason, iso(now), recording_id),
    )
    _event(conn, recording_id, None, "info", f"status {current} → {target}", now)


def _owned_stage(conn: sqlite3.Connection, stage_id: str, worker_id: str) -> sqlite3.Row:
    row: sqlite3.Row | None = conn.execute(
        "SELECT s.*, r.status AS recording_status FROM stages s "
        "JOIN recordings r ON r.id = s.recording_id WHERE s.id = ?",
        (stage_id,),
    ).fetchone()
    if row is None or row["status"] != "running" or row["lease_owner"] != worker_id:
        raise LeaseLostError(f"stage {stage_id} is not running under {worker_id}")
    return row


_CLAIM_QUERY = f"""
SELECT s.id, s.recording_id, s.name, s.attempt, r.status AS recording_status
FROM stages s JOIN recordings r ON r.id = s.recording_id
WHERE s.status = 'pending'
  AND s.cancel_requested = 0
  AND s.attempt < s.max_attempts
  AND s.name NOT IN ({", ".join("?" for _ in HUMAN_STAGES)})
  AND r.status IN ({", ".join("?" for _ in ACTIVE_RECORDING_STATUSES)})
  AND NOT EXISTS (
    SELECT 1 FROM stages p
    WHERE p.recording_id = s.recording_id AND p.ordinal < s.ordinal AND p.status <> 'succeeded'
  )
  AND NOT EXISTS (
    SELECT 1 FROM stages q WHERE q.recording_id = s.recording_id AND q.status = 'running'
  )
ORDER BY r.created_at, s.ordinal
LIMIT 1
"""  # noqa: S608 - placeholders only; no values are interpolated


def has_runnable(conn: sqlite3.Connection, *, max_concurrency: int = 1) -> bool:
    """Whether claim_next would find a stage now (read only, no transaction)."""
    running = conn.execute("SELECT count(*) FROM stages WHERE status = 'running'").fetchone()[0]
    if running >= max_concurrency:
        return False
    row = conn.execute(_CLAIM_QUERY, (*sorted(HUMAN_STAGES), *ACTIVE_RECORDING_STATUSES)).fetchone()
    return row is not None


def claim_next(
    conn: sqlite3.Connection,
    *,
    worker_id: str,
    lease_seconds: float,
    max_concurrency: int = 1,
    now: datetime | None = None,
) -> Claim | None:
    """Claim the next runnable stage, or return None when nothing may start now."""
    moment = now or utcnow()
    with _immediate(conn):
        running = conn.execute("SELECT count(*) FROM stages WHERE status = 'running'").fetchone()[0]
        if running >= max_concurrency:
            return None
        row = conn.execute(
            _CLAIM_QUERY, (*sorted(HUMAN_STAGES), *ACTIVE_RECORDING_STATUSES)
        ).fetchone()
        if row is None:
            return None
        _check_stage("pending", "running")
        expires = later(moment, lease_seconds)
        conn.execute(
            "UPDATE stages SET status = 'running', attempt = attempt + 1, lease_owner = ?, "
            "lease_expires_at = ?, heartbeat_at = ?, started_at = ?, finished_at = NULL, "
            "error_json = NULL, progress_json = NULL WHERE id = ? AND status = 'pending'",
            (worker_id, expires, iso(moment), iso(moment), row["id"]),
        )
        recording_status = str(row["recording_status"])
        if recording_status == "QUEUED":
            _set_recording_status(conn, row["recording_id"], "PROCESSING", None, moment)
            recording_status = "PROCESSING"
        if row["name"] in RENDER_PHASE_STAGES and recording_status == "PROCESSING":
            _set_recording_status(conn, row["recording_id"], "RENDERING", None, moment)
        attempt = int(row["attempt"]) + 1
        _event(
            conn, row["recording_id"], row["name"], "info", f"started (attempt {attempt})", moment
        )
        return Claim(
            stage_id=row["id"],
            recording_id=row["recording_id"],
            name=row["name"],
            attempt=attempt,
            lease_expires_at=expires,
        )


def heartbeat(
    conn: sqlite3.Connection,
    *,
    stage_id: str,
    worker_id: str,
    lease_seconds: float,
    progress: Progress | None = None,
    now: datetime | None = None,
) -> bool:
    """Extend the lease. Returns True when cancellation was requested."""
    moment = now or utcnow()
    with _immediate(conn):
        row = _owned_stage(conn, stage_id, worker_id)
        conn.execute(
            "UPDATE stages SET lease_expires_at = ?, heartbeat_at = ?, "
            "progress_json = COALESCE(?, progress_json) WHERE id = ?",
            (
                later(moment, lease_seconds),
                iso(moment),
                progress.to_json() if progress else None,
                stage_id,
            ),
        )
        return bool(row["cancel_requested"])


def _advance_recording(conn: sqlite3.Connection, recording_id: str, now: datetime) -> None:
    status = conn.execute("SELECT status FROM recordings WHERE id = ?", (recording_id,)).fetchone()
    if status["status"] not in ACTIVE_RECORDING_STATUSES:
        return
    nxt = conn.execute(
        "SELECT name, status FROM stages WHERE recording_id = ? AND status <> 'succeeded' "
        "ORDER BY ordinal LIMIT 1",
        (recording_id,),
    ).fetchone()
    if nxt is None:
        _set_recording_status(conn, recording_id, "COMPLETED", None, now)
    elif nxt["name"] in HUMAN_STAGES and nxt["status"] == "pending":
        # Automatic-mode approval is decided by validation gates (TASK-011); until then
        # every recording stops for a person here.
        _set_recording_status(conn, recording_id, "AWAITING_REVIEW", None, now)


def complete(
    conn: sqlite3.Connection,
    *,
    stage_id: str,
    worker_id: str,
    now: datetime | None = None,
    review_reason: str | None = None,
) -> None:
    moment = now or utcnow()
    with _immediate(conn):
        row = _owned_stage(conn, stage_id, worker_id)
        _check_stage("running", "succeeded")
        conn.execute(
            "UPDATE stages SET status = 'succeeded', lease_owner = NULL, lease_expires_at = NULL, "
            "finished_at = ? WHERE id = ?",
            (iso(moment), stage_id),
        )
        if review_reason is not None:
            review = conn.execute(
                "SELECT id, status FROM stages WHERE recording_id = ? AND name = 'review'",
                (row["recording_id"],),
            ).fetchone()
            if review is None:
                raise InvalidTransitionError("quality review requires a review stage")
            if review["status"] == "succeeded":
                _check_stage("succeeded", "invalidated")
                _check_stage("invalidated", "pending")
                conn.execute(
                    "UPDATE stages SET status = 'pending', started_at = NULL, finished_at = NULL "
                    "WHERE id = ?",
                    (review["id"],),
                )
            elif review["status"] != "pending":
                raise InvalidTransitionError("review stage cannot accept findings")
            _event(conn, row["recording_id"], row["name"], "warning", review_reason, moment)
            _set_recording_status(
                conn, row["recording_id"], "AWAITING_REVIEW", review_reason[:1000], moment
            )
        else:
            _event(conn, row["recording_id"], row["name"], "info", "succeeded", moment)
            _advance_recording(conn, row["recording_id"], moment)


def fail(
    conn: sqlite3.Connection,
    *,
    stage_id: str,
    worker_id: str,
    code: str,
    message: str,
    retryable: bool,
    now: datetime | None = None,
) -> str:
    """Record a failure. Retries while the attempt budget lasts; returns the new stage status."""
    moment = now or utcnow()
    with _immediate(conn):
        row = _owned_stage(conn, stage_id, worker_id)
        return _fail_locked(conn, row, code, message, retryable, moment)


def _fail_locked(
    conn: sqlite3.Connection,
    row: sqlite3.Row,
    code: str,
    message: str,
    retryable: bool,
    moment: datetime,
) -> str:
    error = json.dumps({"code": code, "message": message[:2000]})
    target = "pending" if retryable and row["attempt"] < row["max_attempts"] else "failed"
    _check_stage(str(row["status"]), target)
    conn.execute(
        "UPDATE stages SET status = ?, lease_owner = NULL, lease_expires_at = NULL, "
        "error_json = ?, finished_at = ? WHERE id = ?",
        (target, error, iso(moment) if target == "failed" else None, row["id"]),
    )
    level = "warning" if target == "pending" else "error"
    _event(conn, row["recording_id"], row["name"], level, f"{code}: {message}", moment)
    if target == "failed" and row["recording_status"] in ACTIVE_RECORDING_STATUSES:
        _set_recording_status(conn, row["recording_id"], "FAILED", f"{row['name']}: {code}", moment)
    return target


def mark_cancelled(
    conn: sqlite3.Connection, *, stage_id: str, worker_id: str, now: datetime | None = None
) -> None:
    moment = now or utcnow()
    with _immediate(conn):
        row = _owned_stage(conn, stage_id, worker_id)
        _check_stage("running", "cancelled")
        conn.execute(
            "UPDATE stages SET status = 'cancelled', lease_owner = NULL, lease_expires_at = NULL, "
            "finished_at = ? WHERE id = ?",
            (iso(moment), stage_id),
        )
        _event(conn, row["recording_id"], row["name"], "info", "cancelled", moment)


def recover_expired(conn: sqlite3.Connection, *, now: datetime | None = None) -> int:
    """Return stages whose worker vanished to the queue (or fail them when out of attempts)."""
    moment = now or utcnow()
    with _immediate(conn):
        rows = conn.execute(
            "SELECT s.*, r.status AS recording_status FROM stages s "
            "JOIN recordings r ON r.id = s.recording_id "
            "WHERE s.status = 'running' AND s.lease_expires_at < ?",
            (iso(moment),),
        ).fetchall()
        for row in rows:
            if row["cancel_requested"]:
                conn.execute(
                    "UPDATE stages SET status = 'cancelled', lease_owner = NULL, "
                    "lease_expires_at = NULL, finished_at = ? WHERE id = ?",
                    (iso(moment), row["id"]),
                )
                _event(conn, row["recording_id"], row["name"], "info", "cancelled", moment)
                continue
            _fail_locked(conn, row, "lease_expired", "worker stopped responding", True, moment)
        return len(rows)


def release(
    conn: sqlite3.Connection,
    *,
    stage_id: str,
    worker_id: str,
    reason: str = "worker shutdown",
    now: datetime | None = None,
) -> None:
    """Return a running stage to the queue (graceful shutdown, lost scheduler lease).

    The attempt is given back, because the stage did not fail; it simply has to run again.
    """
    moment = now or utcnow()
    with _immediate(conn):
        row = _owned_stage(conn, stage_id, worker_id)
        _check_stage("running", "pending")
        conn.execute(
            "UPDATE stages SET status = 'pending', attempt = max(attempt - 1, 0), "
            "lease_owner = NULL, lease_expires_at = NULL, progress_json = NULL WHERE id = ?",
            (stage_id,),
        )
        _event(conn, row["recording_id"], row["name"], "info", f"released ({reason})", moment)


def approve_review(
    conn: sqlite3.Connection, *, recording_id: str, actor: str, now: datetime | None = None
) -> None:
    """Mark the pending review stage done and let processing continue.

    Used by the automatic-mode gate and, later, by organizer approval in the web app.
    """
    moment = now or utcnow()
    with _immediate(conn):
        recording = conn.execute(
            "SELECT status FROM recordings WHERE id = ?", (recording_id,)
        ).fetchone()
        if recording is None or recording["status"] != "AWAITING_REVIEW":
            raise InvalidTransitionError("recording is not awaiting review")
        review = conn.execute(
            "SELECT id, ordinal, status FROM stages WHERE recording_id = ? AND name = 'review'",
            (recording_id,),
        ).fetchone()
        if review is None or review["status"] != "pending":
            raise InvalidTransitionError("review stage is not pending")
        _check_stage("pending", "running")
        _check_stage("running", "succeeded")
        conn.execute(
            "UPDATE stages SET status = 'succeeded', attempt = attempt + 1, started_at = ?, "
            "finished_at = ?, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?",
            (iso(moment), iso(moment), review["id"]),
        )
        nxt = conn.execute(
            "SELECT name FROM stages WHERE recording_id = ? AND ordinal > ? "
            "AND status <> 'succeeded' ORDER BY ordinal LIMIT 1",
            (recording_id, review["ordinal"]),
        ).fetchone()
        if nxt is None:
            target = "COMPLETED"
        elif nxt["name"] in RENDER_PHASE_STAGES:
            target = "RENDERING"
        else:
            target = "PROCESSING"
        _set_recording_status(conn, recording_id, target, None, moment)
        _event(conn, recording_id, "review", "info", f"review approved by {actor[:80]}", moment)


def note_review_reason(
    conn: sqlite3.Connection, *, recording_id: str, reason: str, now: datetime | None = None
) -> None:
    """Explain why a recording waits for a person (shown in the web app)."""
    moment = now or utcnow()
    with _immediate(conn):
        conn.execute(
            "UPDATE recordings SET status_reason = ?, updated_at = ?, revision = revision + 1 "
            "WHERE id = ? AND status = 'AWAITING_REVIEW'",
            (reason[:1000], iso(moment), recording_id),
        )
        _event(conn, recording_id, "review", "info", reason, moment)
