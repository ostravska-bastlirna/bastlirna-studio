"""Completed reels can be edited after normal workspace cleanup, without Whisper/AI."""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

import pytest

from studio_worker.pipeline.registry import build_stages
from studio_worker.pipeline.services import StageServices, TranscribeRequest
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.worker import Worker
from studio_worker.storage.store import LocalObjectStore
from tests.media_fixtures import MediaFixtures
from tests.pipeline.test_pipeline import PLANS, ROOMY, _create, _errors, fake_transcriber
from tests.pipeline.test_reels_and_metadata import _highlight


def test_completed_reel_revision_restores_artifacts_after_workspace_cleanup(
    media: MediaFixtures,
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("STUDIO_ALLOW_FALLBACK_FONT", "1")
    root = tmp_path / "store"
    plan = [*PLANS["single_video"], "highlights", "previews", "reels", "check", "persist"]
    recording = _create(conn, root, "single_video", {"original_video": [media.single_video]}, plan)
    workspace = tmp_path / "workspace" / recording
    (workspace / "work").mkdir(parents=True)
    (workspace / "work" / "highlights.json").write_text(
        json.dumps(
            {
                "version": 1,
                "highlights": [_highlight("H01", "S0002", "S0003", 3.2, 7.8, selected=True)],
            }
        )
    )
    settings = WorkerSettings(
        worker_id="t",
        database_path=db_path,
        workspace_dir=workspace.parent,
        heartbeat_seconds=0.5,
        lease_seconds=60,
        reel_min_seconds=1,
    )
    services = StageServices(store=LocalObjectStore(root), transcriber=fake_transcriber)
    worker = Worker(settings, stages=build_stages(services), probes=ROOMY)
    for _ in range(20):
        if not worker.run_once(conn, threading.Event()):
            break
    assert _errors(conn, recording) == []
    assert not workspace.exists()
    before = conn.execute(
        "SELECT sha256 FROM artifacts WHERE recording_id = ? AND kind = 'reel'", (recording,)
    ).fetchone()[0]
    # Same state mutation as the authenticated web revision, including original cue timing.
    conn.execute("BEGIN IMMEDIATE")
    cues = json.loads(
        conn.execute(
            "SELECT cues_json FROM reel_captions WHERE recording_id = ?", (recording,)
        ).fetchone()[0]
    )
    cues[0]["text"] = "Opravený titulek."
    conn.execute(
        "UPDATE reel_captions SET cues_json = ?, edited_by = 'human' WHERE recording_id = ?",
        (json.dumps(cues), recording),
    )
    conn.execute("INSERT INTO reel_revisions VALUES (?, 1)", (recording,))
    conn.execute("UPDATE recordings SET status = 'PROCESSING' WHERE id = ?", (recording,))
    conn.execute(
        "UPDATE stages SET status = 'pending', finished_at = NULL, max_attempts = attempt + 1 "
        "WHERE recording_id = ?",
        (recording,),
    )
    conn.execute("COMMIT")

    def no_transcription(_request: TranscribeRequest) -> list[str]:
        pytest.fail("a caption revision must use the persisted transcript")

    worker = Worker(
        settings,
        stages=build_stages(
            StageServices(
                store=LocalObjectStore(root),
                transcriber=no_transcription,
            )
        ),
        probes=ROOMY,
    )
    for _ in range(20):
        if not worker.run_once(conn, threading.Event()):
            break
    assert _errors(conn, recording) == []
    assert (
        conn.execute("SELECT status FROM recordings WHERE id = ?", (recording,)).fetchone()[0]
        == "COMPLETED"
    )
    assert not workspace.exists()
    assert (
        conn.execute(
            "SELECT sha256 FROM artifacts WHERE recording_id = ? AND kind = 'reel'", (recording,)
        ).fetchone()[0]
        != before
    )
    assert conn.execute("SELECT count(*) FROM reel_revisions").fetchone()[0] == 0
