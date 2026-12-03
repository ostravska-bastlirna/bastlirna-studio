from __future__ import annotations

import multiprocessing
import os
import signal
import sqlite3
import sys
import threading
import time
from pathlib import Path

import pytest

from studio_worker.jobs.db import connect
from studio_worker.runtime.admission import Probes
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import StageContext, StageError, StageRegistry
from studio_worker.runtime.worker import Worker
from tests.jobs.conftest import add_recording, recording_status, stage_status

GIB = 1024**3
ROOMY = Probes(
    free_disk=lambda _p: 500 * GIB,
    workspace_size=lambda _p: 0,
    available_memory=lambda: 8 * GIB,
    load_per_cpu=lambda: 0.1,
)


def _settings(db_path: Path, tmp_path: Path, **overrides: float) -> WorkerSettings:
    base = WorkerSettings(
        worker_id="test-worker",
        database_path=db_path,
        workspace_dir=tmp_path / "workspace",
        lease_seconds=overrides.get("lease_seconds", 10),
        heartbeat_seconds=overrides.get("heartbeat_seconds", 0.5),
        poll_seconds=0.1,
        shutdown_grace_seconds=2,
    )
    return base


def _write_marker(ctx: StageContext) -> None:
    (ctx.workspace / f"{ctx.claim.name}.done").write_text("ok", encoding="utf-8")


def _drain(worker: Worker, conn: sqlite3.Connection, limit: int = 20) -> int:
    stop = threading.Event()
    ran = 0
    while ran < limit and worker.run_once(conn, stop):
        ran += 1
    return ran


def _attempt(conn: sqlite3.Connection, stage_id: str) -> int:
    return int(conn.execute("SELECT attempt FROM stages WHERE id = ?", (stage_id,)).fetchone()[0])


def _error_code(conn: sqlite3.Connection, stage_id: str) -> str:
    row = conn.execute(
        "SELECT json_extract(error_json, '$.code') FROM stages WHERE id = ?", (stage_id,)
    )
    return str(row.fetchone()[0])


def test_runs_all_stages_and_removes_the_workspace(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, stages = add_recording(conn, ["ingest", "probe"])
    registry: StageRegistry = {"ingest": _write_marker, "probe": _write_marker}
    worker = Worker(_settings(db_path, tmp_path), stages=registry, probes=ROOMY)

    assert _drain(worker, conn) == 2
    assert recording_status(conn, recording) == "COMPLETED"
    assert all(stage_status(conn, stage) == "succeeded" for stage in stages.values())
    assert not (tmp_path / "workspace" / recording).exists()


def test_unimplemented_stage_fails_instead_of_succeeding(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, stages = add_recording(conn, ["ingest", "probe"])
    worker = Worker(_settings(db_path, tmp_path), stages={"ingest": _write_marker}, probes=ROOMY)

    _drain(worker, conn)

    assert stage_status(conn, stages["probe"]) == "failed"
    assert _error_code(conn, stages["probe"]) == "stage_not_implemented"
    assert recording_status(conn, recording) == "FAILED"
    # A failed recording keeps its workspace so a retry does not start from scratch.
    assert (tmp_path / "workspace" / recording / "ingest.done").exists()


def test_admission_keeps_work_queued(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, stages = add_recording(conn, ["ingest"])
    low_disk = Probes(
        free_disk=lambda _p: 1 * GIB,
        workspace_size=lambda _p: 0,
        available_memory=lambda: 8 * GIB,
        load_per_cpu=lambda: 0.1,
    )
    worker = Worker(_settings(db_path, tmp_path), stages={"ingest": _write_marker}, probes=low_disk)

    assert worker.run_once(conn, threading.Event()) is False
    assert stage_status(conn, stages["ingest"]) == "pending"
    assert recording_status(conn, recording) == "QUEUED"


def _worker_row(conn: sqlite3.Connection) -> sqlite3.Row:
    row = conn.execute(
        "SELECT admission, reasons_json, seen_at, stale_after, changed_at FROM worker_status "
        "WHERE worker_id = 'test-worker'"
    ).fetchone()
    assert row is not None
    return row  # type: ignore[no-any-return]


def test_paused_admission_is_visible_to_the_ui(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    add_recording(conn, ["ingest"])
    free = {"bytes": 1 * GIB}
    probes = Probes(
        free_disk=lambda _p: free["bytes"],
        workspace_size=lambda _p: 0,
        available_memory=lambda: 8 * GIB,
        load_per_cpu=lambda: 0.1,
    )
    worker = Worker(_settings(db_path, tmp_path), stages={"ingest": _write_marker}, probes=probes)

    worker.run_once(conn, threading.Event())
    paused = _worker_row(conn)
    assert paused["admission"] == "paused"
    assert paused["reasons_json"] == '["low_disk"]'
    assert paused["stale_after"] > paused["seen_at"]

    free["bytes"] = 500 * GIB
    assert worker.run_once(conn, threading.Event()) is True
    reopened = _worker_row(conn)
    assert reopened["admission"] == "open"
    assert reopened["reasons_json"] == "[]"
    assert reopened["changed_at"] >= paused["changed_at"]


def test_retryable_errors_use_the_attempt_budget(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, stages = add_recording(conn, ["probe"], max_attempts=2)

    def flaky(_ctx: StageContext) -> None:
        raise StageError("ffprobe_failed", "exit 1", retryable=True)

    worker = Worker(_settings(db_path, tmp_path), stages={"probe": flaky}, probes=ROOMY)

    worker.run_once(conn, threading.Event())
    assert stage_status(conn, stages["probe"]) == "pending"
    worker.run_once(conn, threading.Event())
    assert stage_status(conn, stages["probe"]) == "failed"
    assert recording_status(conn, recording) == "FAILED"


def test_unexpected_exceptions_are_recorded_without_details(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    _, stages = add_recording(conn, ["probe"], max_attempts=1)

    def broken(_ctx: StageContext) -> None:
        raise KeyError("secret-looking-detail")

    worker = Worker(_settings(db_path, tmp_path), stages={"probe": broken}, probes=ROOMY)
    worker.run_once(conn, threading.Event())

    error = conn.execute(
        "SELECT error_json FROM stages WHERE id = ?", (stages["probe"],)
    ).fetchone()[0]
    assert '"internal_error"' in error
    assert "secret-looking-detail" not in error


def _sleep_command(ctx: StageContext) -> None:
    ctx.run([sys.executable, "-c", "import time; time.sleep(60)"], log_name="sleep")


def test_organizer_cancellation_kills_the_running_command(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, stages = add_recording(conn, ["probe"])
    worker = Worker(_settings(db_path, tmp_path), stages={"probe": _sleep_command}, probes=ROOMY)

    def cancel_when_running() -> None:
        other = connect(db_path)
        while stage_status(other, stages["probe"]) != "running":
            time.sleep(0.05)
        other.execute("UPDATE stages SET cancel_requested = 1 WHERE id = ?", (stages["probe"],))
        other.execute("UPDATE recordings SET status = 'CANCELLED' WHERE id = ?", (recording,))
        other.close()

    canceller = threading.Thread(target=cancel_when_running)
    canceller.start()
    started = time.monotonic()
    worker.run_once(conn, threading.Event())
    canceller.join()

    assert time.monotonic() - started < 30
    assert stage_status(conn, stages["probe"]) == "cancelled"
    assert not (tmp_path / "workspace" / recording).exists()


def test_graceful_shutdown_releases_the_stage_without_using_an_attempt(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, stages = add_recording(conn, ["probe"], max_attempts=1)
    worker = Worker(_settings(db_path, tmp_path), stages={"probe": _sleep_command}, probes=ROOMY)
    stop = threading.Event()

    def stop_when_running() -> None:
        other = connect(db_path)
        while stage_status(other, stages["probe"]) != "running":
            time.sleep(0.05)
        other.close()
        stop.set()

    stopper = threading.Thread(target=stop_when_running)
    stopper.start()
    worker.run_once(conn, stop)
    stopper.join()

    assert stage_status(conn, stages["probe"]) == "pending"
    assert _attempt(conn, stages["probe"]) == 0
    assert recording_status(conn, recording) == "PROCESSING"


# --- real crash: the worker process is killed with SIGKILL mid-stage -------------------


def _hang(_ctx: StageContext) -> None:
    time.sleep(300)


def _crashing_worker(db_path: str, workspace: str) -> None:
    settings = WorkerSettings(
        worker_id="doomed",
        database_path=Path(db_path),
        workspace_dir=Path(workspace),
        lease_seconds=2,
        heartbeat_seconds=0.5,
        poll_seconds=0.1,
    )
    Worker(settings, stages={"ingest": _write_marker, "probe": _hang}, probes=ROOMY).run(
        threading.Event()
    )


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
def test_killed_worker_is_resumed_from_the_interrupted_stage(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, stages = add_recording(conn, ["ingest", "probe", "proxy"], max_attempts=3)
    ctx = multiprocessing.get_context("spawn")
    doomed = ctx.Process(target=_crashing_worker, args=(str(db_path), str(tmp_path / "workspace")))
    doomed.start()
    deadline = time.monotonic() + 30
    while stage_status(conn, stages["probe"]) != "running":
        assert time.monotonic() < deadline, "worker never reached the probe stage"
        time.sleep(0.05)
    assert doomed.pid is not None
    os.kill(doomed.pid, signal.SIGKILL)
    doomed.join(timeout=10)
    time.sleep(2.5)  # let the 2 s lease expire

    survivor = Worker(
        _settings(db_path, tmp_path),
        stages={"ingest": _write_marker, "probe": _write_marker, "proxy": _write_marker},
        probes=ROOMY,
    )
    _drain(survivor, conn)

    assert _attempt(conn, stages["ingest"]) == 1  # not redone
    assert _attempt(conn, stages["probe"]) == 2  # resumed
    assert recording_status(conn, recording) == "COMPLETED"


def test_retention_runs_when_due_and_cleans_finished_workspaces(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording_id, _ = add_recording(conn, [], status="COMPLETED")
    settings = _settings(db_path, tmp_path)
    (settings.workspace_dir / recording_id).mkdir(parents=True)
    worker = Worker(settings, stages={})

    assert worker.maybe_run_retention(conn, now=100.0)
    assert not (settings.workspace_dir / recording_id).exists()
    # Not again until the interval has passed.
    assert not worker.maybe_run_retention(conn, now=100.0 + settings.retention_interval_seconds - 1)
    assert worker.maybe_run_retention(conn, now=100.0 + settings.retention_interval_seconds)


def test_deleting_a_recording_stops_its_running_command_without_recreating_jobs(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, _ = add_recording(conn, ["probe", "proxy"])
    started = threading.Event()
    stopped = threading.Event()

    def running(ctx: StageContext) -> None:
        started.set()
        try:
            _sleep_command(ctx)
        finally:
            stopped.set()

    def delete_when_started() -> None:
        if started.wait(5):
            other = connect(db_path)
            other.execute("DELETE FROM recordings WHERE id = ?", (recording,))
            other.close()

    worker = Worker(_settings(db_path, tmp_path), stages={"probe": running}, probes=ROOMY)
    deleter = threading.Thread(target=delete_when_started)
    deleter.start()
    before = time.monotonic()
    worker.run_once(conn, threading.Event())
    deleter.join(timeout=5)

    assert stopped.is_set()
    assert time.monotonic() - before < 10
    assert conn.execute("SELECT * FROM recordings WHERE id = ?", (recording,)).fetchall() == []
    assert (
        conn.execute("SELECT * FROM stages WHERE recording_id = ?", (recording,)).fetchall() == []
    )
    assert not worker.run_once(conn, threading.Event())


@pytest.mark.parametrize("mode", ["review", "automatic"])
def test_quality_findings_pause_for_review_and_resume_without_rechecking(
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
) -> None:
    import importlib
    import json

    from studio_worker.jobs.queue import approve_review
    from studio_worker.pipeline.check import check
    from studio_worker.pipeline.services import StageServices
    from studio_worker.storage.store import LocalObjectStore

    recording, stages = add_recording(
        conn, ["review", "check", "persist"], status="RENDERING", mode=mode
    )
    conn.execute("UPDATE stages SET status = 'succeeded' WHERE id = ?", (stages["review"],))
    settings = _settings(db_path, tmp_path)
    work = settings.workspace_dir / recording / "work"
    work.mkdir(parents=True)
    (work / "reels.json").write_text(json.dumps({"reels": [{"id": "H01", "path": "reel.mp4"}]}))
    (work / "probe.json").write_text(json.dumps({"profile": "single_video"}))
    (work.parent / "reel.mp4").write_bytes(b"review media")
    module = importlib.import_module("studio_worker.pipeline.check")
    monkeypatch.setattr(module, "_alignment", lambda *_args: None)
    monkeypatch.setattr(module, "_check_reel", lambda *_args: ["not 1080x1920"])
    services = StageServices(store=LocalObjectStore(tmp_path / "store"), transcriber=lambda _r: [])
    worker = Worker(
        settings,
        stages={"check": lambda ctx: check(ctx, services), "persist": _write_marker},
        probes=ROOMY,
    )

    assert _drain(worker, conn) == 1
    assert recording_status(conn, recording) == "AWAITING_REVIEW"
    assert stage_status(conn, stages["check"]) == "succeeded"
    assert stage_status(conn, stages["persist"]) == "pending"
    reason = conn.execute(
        "SELECT status_reason FROM recordings WHERE id = ?", (recording,)
    ).fetchone()[0]
    assert "H01" in reason and "not 1080x1920" in reason
    assert (
        conn.execute(
            "SELECT count(*) FROM recording_events WHERE recording_id = ? AND level = 'error'",
            (recording,),
        ).fetchone()[0]
        == 0
    )
    assert (work / "check.json").exists()
    assert {
        row[0]
        for row in conn.execute(
            "SELECT kind FROM artifacts WHERE recording_id = ? AND available = 1", (recording,)
        )
    } == {"reel", "metadata"}

    approve_review(conn, recording_id=recording, actor="organizer")
    assert _drain(worker, conn) == 1
    assert recording_status(conn, recording) == "COMPLETED"
    assert _attempt(conn, stages["check"]) == 1
