"""Per-recording reel duration survives AI selection and downstream validation."""

from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

import pytest

from studio_worker.ai.settings import AISettings
from studio_worker.ai.stage import ai_editorial
from studio_worker.jobs.queue import Claim
from studio_worker.pipeline.editorial import highlights
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_json
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import StageContext
from studio_worker.storage.store import LocalObjectStore
from tests.ai.test_editorial import CHUNK_1, FINAL, ScriptedProvider, _candidate, _transcript
from tests.jobs.conftest import add_recording


@pytest.mark.parametrize(
    ("mode", "duration", "ranges", "expected"),
    [
        ("sections", 20, [("S0005", "S0009")], 19.5),
        ("sections", 90, [("S0005", "S0026")], 87.5),
        ("montage", 25, [("S0005", "S0007"), ("S0021", "S0023")], 23.0),
        ("montage", 5, [("S0005", "S0005")], 3.5),
        ("sections", None, [("S0005", "S0012")], 31.5),
    ],
)
def test_duration_reaches_ai_and_highlights_validation(
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
    mode: str,
    duration: int | None,
    ranges: list[tuple[str, str]],
    expected: float,
) -> None:
    recording, stages = add_recording(conn, ["ai_editorial", "highlights"])
    settings: dict[str, object] = {"mode": mode, "count": 1}
    if duration is not None:
        settings["durationSeconds"] = duration
    conn.execute(
        "UPDATE recordings SET input_json = ? WHERE id = ?",
        (json.dumps({"outputs": ["reels"], "reelSettings": settings}), recording),
    )
    ctx = StageContext(
        Claim(stages["ai_editorial"], recording, "ai_editorial", 1, "x"),
        WorkerSettings(worker_id="t", database_path=db_path, workspace_dir=tmp_path),
        tmp_path / recording,
        threading.Event(),
        lambda _p: None,
    )
    work = work_dir(ctx.workspace)
    write_json(work / "transcript.json", _transcript())
    write_json(work / "probe.json", {"sources": {"microphone": {"duration": 160}}})
    write_json(work / "audio.json", {"source_role": "microphone"})
    provider = ScriptedProvider(
        [
            {**CHUNK_1, "candidates": [_candidate(first, last) for first, last in ranges]},
            {**FINAL, "ranking": [f"C{i:02d}" for i in range(1, len(ranges) + 1)]},
        ]
    )
    services = StageServices(
        store=LocalObjectStore(tmp_path / "store"),
        transcriber=lambda _r: [],
        llm=provider,
        ai=AISettings(
            provider="scripted", model="fake-model", base_url="http://unused", chunk_chars=40000
        ),
    )

    ai_editorial(ctx, services)
    highlights(ctx, services)

    items = read_manifest(ctx.workspace, "highlights.validated.json")["highlights"]
    assert len(items) == 1
    parts = items[0].get("segments", [items[0]])
    assert sum(p["end"] - p["start"] for p in parts) == expected
