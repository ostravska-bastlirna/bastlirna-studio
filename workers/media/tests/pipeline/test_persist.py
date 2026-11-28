"""Publishing outputs: idempotent rows and failure handling (TASK-023)."""

from __future__ import annotations

import json
import re
import sqlite3
import threading
from pathlib import Path

import pytest

from studio_worker.contracts.storage_keys import ULID_PATTERN
from studio_worker.ids import new_ulid
from studio_worker.jobs.queue import Claim
from studio_worker.pipeline.persist import persist
from studio_worker.pipeline.services import StageServices
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import StageContext, StageError
from studio_worker.storage.objects import StoredObject
from studio_worker.storage.store import LocalObjectStore
from tests.jobs.conftest import add_recording


def _context(conn: sqlite3.Connection, db_path: Path, tmp_path: Path) -> StageContext:
    recording, stages = add_recording(conn, ["persist"])
    workspace = tmp_path / "ws" / recording
    (workspace / "work").mkdir(parents=True)
    (workspace / "output" / "subtitles").mkdir(parents=True)
    (workspace / "work" / "transcript.json").write_text(json.dumps({"version": 1}))
    (workspace / "output" / "subtitles" / "lecture.cs.srt").write_text(
        "1\n00:00:00,000 --> 00:00:01,000\nAhoj\n"
    )
    settings = WorkerSettings(worker_id="t", database_path=db_path, workspace_dir=tmp_path / "ws")
    claim = Claim(
        stage_id=stages["persist"],
        recording_id=recording,
        name="persist",
        attempt=1,
        lease_expires_at="x",
    )
    return StageContext(claim, settings, workspace, threading.Event(), lambda _p: None)


def test_republishing_replaces_rows_instead_of_duplicating(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    ctx = _context(conn, db_path, tmp_path)
    services = StageServices(store=LocalObjectStore(tmp_path / "store"), transcriber=lambda _r: [])

    persist(ctx, services)
    (ctx.workspace / "output" / "subtitles" / "lecture.cs.srt").write_text("changed\n")
    persist(ctx, services)

    rows = conn.execute(
        "SELECT object_key, size_bytes FROM artifacts WHERE recording_id = ?",
        (ctx.claim.recording_id,),
    ).fetchall()
    assert len(rows) == 2
    assert dict(rows)[
        f"recordings/{ctx.claim.recording_id}/outputs/subtitles/lecture.cs.srt"
    ] == len("changed\n")


class _BrokenStore(LocalObjectStore):
    def upload(self, key: str, path: Path, *, content_type: str) -> StoredObject:
        raise OSError("disk full")


def test_failed_upload_is_retryable_and_writes_no_row(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    ctx = _context(conn, db_path, tmp_path)
    services = StageServices(store=_BrokenStore(tmp_path / "store"), transcriber=lambda _r: [])

    with pytest.raises(StageError) as error:
        persist(ctx, services)

    assert (error.value.code, error.value.retryable) == ("upload_failed", True)
    assert conn.execute("SELECT count(*) FROM artifacts").fetchone()[0] == 0
    assert ctx.workspace.exists()


def test_nothing_to_persist_without_a_transcript(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    ctx = _context(conn, db_path, tmp_path)
    (ctx.workspace / "work" / "transcript.json").unlink()

    with pytest.raises(StageError, match="nothing to persist"):
        persist(
            ctx,
            StageServices(store=LocalObjectStore(tmp_path / "store"), transcriber=lambda _r: []),
        )


def test_python_ulids_match_the_contract() -> None:
    ids = {new_ulid() for _ in range(200)}

    assert len(ids) == 200
    assert all(re.fullmatch(ULID_PATTERN, value) for value in ids)
    assert new_ulid(0).startswith("0000000000")
    with pytest.raises(ValueError):
        new_ulid(2**48)
