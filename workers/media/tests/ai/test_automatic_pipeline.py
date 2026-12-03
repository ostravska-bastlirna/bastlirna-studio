"""Automatic mode end to end with a scripted LLM: approve when safe, stop when not."""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

import pytest

from studio_worker.ai.settings import AISettings
from studio_worker.pipeline.registry import build_stages
from studio_worker.pipeline.services import StageServices
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.worker import Worker
from studio_worker.storage.store import LocalObjectStore
from tests.ai.test_editorial import ScriptedProvider
from tests.jobs.conftest import recording_status
from tests.media_fixtures import MediaFixtures
from tests.pipeline.test_pipeline import PLANS, ROOMY, _create, _errors, fake_transcriber

PLAN = [
    *PLANS["camera_mic_screen"], "ai_editorial", "edit_plan", "highlights", "previews", "review",
    "render", "reels", "check", "metadata", "persist",
]  # fmt: skip
CHUNK = {
    "summary": "Pozdrav a plán stavby meteostanice.",
    "talk_starts_at": None,
    "qa_starts_at": None,
    "candidates": [
        {"start_sentence": "S0002", "end_sentence": "S0003", "hook": "Meteostanice z ESP32",
         "title": "Stavíme meteostanici", "why": "Jasné shrnutí.", "keywords": ["ESP32"]},
    ],
    "chapters": [{"sentence": "S0001", "title": "Úvod"}, {"sentence": "S0002", "title": "Stavba"}],
}  # fmt: skip
FINAL = {
    "title": "Meteostanice z ESP32",
    "description": "Krátká ukázka stavby meteostanice.",
    "keywords": ["ESP32"],
    "ranking": ["C01"],
    "chapters": [{"sentence": "S0001", "title": "Úvod"}, {"sentence": "S0002", "title": "Stavba"}],
}
AI = AISettings(provider="scripted", model="fake-model", base_url="http://unused", reels_count=1)


def _run(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path, screen: Path
) -> str:
    store = tmp_path / "store"
    inputs = {
        "original_camera": [media.camera],
        "original_microphone": [media.microphone],
        "original_screen": [screen],
    }
    recording = _create(conn, store, "camera_mic_screen", inputs, plan=PLAN, mode="automatic")
    settings = WorkerSettings(
        worker_id="t", database_path=db_path, workspace_dir=tmp_path / "workspace",
        heartbeat_seconds=0.5, lease_seconds=60, poll_seconds=5, reel_min_seconds=3, reel_max_seconds=15,
    )  # fmt: skip
    services = StageServices(
        store=LocalObjectStore(store), transcriber=fake_transcriber,
        llm=ScriptedProvider([CHUNK, FINAL]), ai=AI,
    )  # fmt: skip
    worker = Worker(settings, stages=build_stages(services), probes=ROOMY)
    for _ in range(40):
        if not worker.run_once(conn, threading.Event()):
            break
    return recording


@pytest.fixture
def fallback_font(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STUDIO_ALLOW_FALLBACK_FONT", "1")


def test_automatic_mode_runs_to_completion_when_every_gate_passes(
    media: MediaFixtures,
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
    fallback_font: None,
) -> None:
    recording = _run(media, conn, db_path, tmp_path, media.screen)

    assert _errors(conn, recording) == []
    assert recording_status(conn, recording) == "COMPLETED"
    events = [row[0] for row in conn.execute(
        "SELECT message FROM recording_events WHERE recording_id = ?", (recording,)
    )]  # fmt: skip
    assert "review approved by automatic mode" in events
    kinds = {
        row[0]
        for row in conn.execute("SELECT kind FROM artifacts WHERE recording_id = ?", (recording,))
    }
    assert {"lecture_video", "reel", "edit_decisions", "highlights"} <= kinds
    prefix = tmp_path / "store" / "recordings" / recording / "outputs" / "metadata"
    decisions = json.loads((prefix / "edit_decisions.json").read_text())["decisions"]
    assert [(d["type"], d["status"]) for d in decisions] == [
        ("pause", "approved"),
        ("pause", "approved"),
        ("pause", "approved"),
        ("pause", "approved"),
    ]
    render = json.loads((prefix / "render.json").read_text())
    # Leading/trailing dead air and both gaps are cut, with 0.12 s word margins.
    assert render["duration"] == pytest.approx(4.7, abs=2 / 30)
    ai = json.loads((prefix / "ai.json").read_text())
    assert (ai["model"], ai["review_required"]) == ("fake-model", False)


def test_automatic_mode_stops_for_review_when_sync_is_uncertain(
    media: MediaFixtures,
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
    fallback_font: None,
) -> None:
    recording = _run(media, conn, db_path, tmp_path, media.screen_silent)

    assert recording_status(conn, recording) == "AWAITING_REVIEW"
    reason = conn.execute(
        "SELECT status_reason FROM recordings WHERE id = ?", (recording,)
    ).fetchone()[0]
    assert "screen synchronization confidence is none" in reason
