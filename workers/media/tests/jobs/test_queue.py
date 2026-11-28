from __future__ import annotations

import multiprocessing
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from studio_worker.jobs.db import SchemaTooOldError, connect, require_schema
from studio_worker.jobs.queue import (
    LeaseLostError,
    Progress,
    claim_next,
    complete,
    fail,
    heartbeat,
    mark_cancelled,
    recover_expired,
)
from tests.jobs.conftest import add_recording, recording_status, stage_status

T0 = datetime(2026, 11, 28, 12, 0, tzinfo=UTC)
LEASE = 60.0


def test_schema_version_is_checked(tmp_path: Path) -> None:
    empty = connect(tmp_path / "empty.sqlite")
    with pytest.raises(SchemaTooOldError):
        require_schema(empty)
    empty.close()


def test_claims_in_order_and_moves_recording_to_processing(conn: sqlite3.Connection) -> None:
    recording, stages = add_recording(conn, ["ingest", "probe"])

    claim = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)

    assert claim is not None
    assert (claim.name, claim.attempt) == ("ingest", 1)
    assert stage_status(conn, stages["ingest"]) == "running"
    assert recording_status(conn, recording) == "PROCESSING"
    # A stage never starts before its predecessor succeeded, and concurrency is bounded.
    assert claim_next(conn, worker_id="w2", lease_seconds=LEASE, now=T0) is None


def test_complete_advances_through_review_gate_and_render_phase(conn: sqlite3.Connection) -> None:
    recording, stages = add_recording(conn, ["transcript", "review", "render"])

    claim = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)
    assert claim is not None
    complete(conn, stage_id=claim.stage_id, worker_id="w1", now=T0)

    # The worker never claims the human review stage.
    assert recording_status(conn, recording) == "AWAITING_REVIEW"
    assert claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0) is None

    # Approval (web app, TASK-015) marks review succeeded and moves the recording on.
    conn.execute("UPDATE stages SET status = 'succeeded' WHERE id = ?", (stages["review"],))
    conn.execute("UPDATE recordings SET status = 'RENDERING' WHERE id = ?", (recording,))
    render = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)
    assert render is not None
    assert render.name == "render"
    complete(conn, stage_id=render.stage_id, worker_id="w1", now=T0)
    assert recording_status(conn, recording) == "COMPLETED"


def test_heartbeat_extends_lease_records_progress_and_reports_cancel(
    conn: sqlite3.Connection,
) -> None:
    _, stages = add_recording(conn, ["transcript"])
    claim = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)
    assert claim is not None

    later = T0 + timedelta(seconds=30)
    cancel = heartbeat(
        conn,
        stage_id=claim.stage_id,
        worker_id="w1",
        lease_seconds=LEASE,
        progress=Progress(completed=10, total=100, unit="seconds"),
        now=later,
    )
    row = conn.execute(
        "SELECT lease_expires_at, progress_json FROM stages WHERE id = ?", (stages["transcript"],)
    ).fetchone()

    assert cancel is False
    assert row["lease_expires_at"] == "2026-11-28T12:01:30.000Z"
    assert '"completed": 10' in row["progress_json"]

    conn.execute("UPDATE stages SET cancel_requested = 1 WHERE id = ?", (claim.stage_id,))
    assert heartbeat(conn, stage_id=claim.stage_id, worker_id="w1", lease_seconds=LEASE) is True
    mark_cancelled(conn, stage_id=claim.stage_id, worker_id="w1")
    assert stage_status(conn, claim.stage_id) == "cancelled"


def test_foreign_worker_cannot_touch_a_lease(conn: sqlite3.Connection) -> None:
    add_recording(conn, ["probe"])
    claim = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)
    assert claim is not None

    with pytest.raises(LeaseLostError):
        heartbeat(conn, stage_id=claim.stage_id, worker_id="w2", lease_seconds=LEASE)
    with pytest.raises(LeaseLostError):
        complete(conn, stage_id=claim.stage_id, worker_id="w2")


def test_failure_retries_within_budget_then_fails_recording(conn: sqlite3.Connection) -> None:
    recording, stages = add_recording(conn, ["probe"], max_attempts=2)

    first = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)
    assert first is not None
    status = fail(
        conn,
        stage_id=first.stage_id,
        worker_id="w1",
        code="ffprobe_failed",
        message="exit 1",
        retryable=True,
        now=T0,
    )
    assert status == "pending"

    second = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)
    assert second is not None
    assert second.attempt == 2
    status = fail(
        conn,
        stage_id=second.stage_id,
        worker_id="w1",
        code="ffprobe_failed",
        message="exit 1",
        retryable=True,
        now=T0,
    )

    assert status == "failed"
    assert stage_status(conn, stages["probe"]) == "failed"
    assert recording_status(conn, recording) == "FAILED"
    assert claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0) is None


def test_non_retryable_failure_stops_immediately(conn: sqlite3.Connection) -> None:
    recording, _ = add_recording(conn, ["probe"], max_attempts=3)
    claim = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)
    assert claim is not None

    fail(
        conn,
        stage_id=claim.stage_id,
        worker_id="w1",
        code="unsupported_codec",
        message="prores",
        retryable=False,
        now=T0,
    )

    assert recording_status(conn, recording) == "FAILED"


def test_restart_recovers_expired_lease_without_redoing_succeeded_stages(
    conn: sqlite3.Connection,
) -> None:
    recording, stages = add_recording(conn, ["ingest", "probe", "proxy"], max_attempts=3)

    done = claim_next(conn, worker_id="old", lease_seconds=LEASE, now=T0)
    assert done is not None
    complete(conn, stage_id=done.stage_id, worker_id="old", now=T0)
    crashed = claim_next(conn, worker_id="old", lease_seconds=LEASE, now=T0)
    assert crashed is not None
    assert crashed.name == "probe"

    # The old worker dies; nothing changes until the lease expires.
    assert recover_expired(conn, now=T0 + timedelta(seconds=30)) == 0
    assert recover_expired(conn, now=T0 + timedelta(seconds=61)) == 1

    resumed = claim_next(conn, worker_id="new", lease_seconds=LEASE, now=T0 + timedelta(seconds=62))
    assert resumed is not None
    assert (resumed.name, resumed.attempt) == ("probe", 2)
    assert stage_status(conn, stages["ingest"]) == "succeeded"
    assert recording_status(conn, recording) == "PROCESSING"
    with pytest.raises(LeaseLostError):
        complete(conn, stage_id=crashed.stage_id, worker_id="old")


def test_expired_lease_of_a_cancelled_stage_ends_cancelled(conn: sqlite3.Connection) -> None:
    _, stages = add_recording(conn, ["probe"])
    claim = claim_next(conn, worker_id="w1", lease_seconds=LEASE, now=T0)
    assert claim is not None
    conn.execute("UPDATE stages SET cancel_requested = 1 WHERE id = ?", (claim.stage_id,))

    recover_expired(conn, now=T0 + timedelta(seconds=120))

    assert stage_status(conn, stages["probe"]) == "cancelled"


def test_oldest_recording_is_served_first_and_inactive_ones_are_skipped(
    conn: sqlite3.Connection,
) -> None:
    add_recording(conn, ["probe"], status="AWAITING_REVIEW", created_at="2026-11-28T08:00:00.000Z")
    add_recording(conn, ["probe"], status="CANCELLED", created_at="2026-11-28T08:30:00.000Z")
    newer, _ = add_recording(conn, ["probe"], created_at="2026-11-28T11:00:00.000Z")
    older, _ = add_recording(conn, ["probe"], created_at="2026-11-28T09:00:00.000Z")

    claim = claim_next(conn, worker_id="w1", lease_seconds=LEASE, max_concurrency=2, now=T0)
    second = claim_next(conn, worker_id="w2", lease_seconds=LEASE, max_concurrency=2, now=T0)

    assert claim is not None
    assert second is not None
    assert (claim.recording_id, second.recording_id) == (older, newer)


def _claim_worker(db_path: str, worker_id: str, results: multiprocessing.Queue[str]) -> None:
    conn = connect(db_path)
    try:
        while True:
            claim = claim_next(conn, worker_id=worker_id, lease_seconds=LEASE, max_concurrency=100)
            if claim is None:
                break
            results.put(claim.stage_id)
            complete(conn, stage_id=claim.stage_id, worker_id=worker_id)
    finally:
        conn.close()


def test_concurrent_workers_never_claim_the_same_stage(db_path: Path) -> None:
    setup = connect(db_path)
    expected: set[str] = set()
    for _ in range(20):
        _, stages = add_recording(setup, ["ingest", "probe", "proxy"])
        expected.update(stages.values())
    setup.close()

    ctx = multiprocessing.get_context("spawn")
    results: multiprocessing.Queue[str] = ctx.Queue()
    workers = [
        ctx.Process(target=_claim_worker, args=(str(db_path), f"w{i}", results)) for i in range(4)
    ]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join(timeout=60)
        assert worker.exitcode == 0

    claimed = [results.get(timeout=5) for _ in range(len(expected))]
    assert results.empty()
    assert len(claimed) == len(set(claimed)) == len(expected)
    assert set(claimed) == expected
