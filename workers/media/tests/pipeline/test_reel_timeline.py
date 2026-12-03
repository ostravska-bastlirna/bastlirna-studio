"""Manual reel cuts use the same source ranges for previews and final renders."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

from studio_worker.jobs.reel_timeline import apply_timeline, source_signature
from studio_worker.runtime.stages import StageError
from tests.jobs.conftest import add_recording
from tests.media_fixtures import MediaFixtures

ORIGINAL: dict[str, Any] = {
    "id": "H01",
    "start": 10.0,
    "end": 110.0,
    "selected": True,
    "segments": [{"start": 10.0, "end": 20.0}, {"start": 100.0, "end": 110.0}],
}


def _save(
    conn: sqlite3.Connection,
    recording: str,
    spans: list[dict[str, float]],
    signature: str | None = None,
) -> None:
    conn.execute(
        "INSERT INTO reel_timeline_edits(recording_id,highlight_id,source_signature,segments_json) VALUES (?, ?, ?, ?)",
        (
            recording,
            "H01",
            signature if signature is not None else source_signature(ORIGINAL),
            json.dumps(spans),
        ),
    )


def test_uses_retained_ranges_without_modifying_the_original(conn: sqlite3.Connection) -> None:
    recording, _ = add_recording(conn, [])
    spans = [{"start": 10.0, "end": 18.0}, {"start": 102.0, "end": 110.0}]
    _save(conn, recording, spans)
    result = apply_timeline(conn, recording, ORIGINAL)
    assert result["segments"] == spans
    assert ORIGINAL["segments"] == [{"start": 10, "end": 20}, {"start": 100, "end": 110}]
    assert result["selected"] is True
    assert source_signature(ORIGINAL) == "10.000000:20.000000|100.000000:110.000000"


def test_source_changes_drop_old_edits(conn: sqlite3.Connection) -> None:
    recording, _ = add_recording(conn, [])
    _save(conn, recording, [{"start": 10, "end": 18}], signature="stale")
    assert apply_timeline(conn, recording, ORIGINAL) == ORIGINAL
    assert conn.execute("SELECT * FROM reel_timeline_edits").fetchall() == []


@pytest.mark.parametrize(
    "spans",
    [
        [],
        [{"start": 5, "end": 18}],
        [{"start": 18, "end": 10}],
        [{"start": 10, "end": 10.1}],
        [{"start": 100, "end": 110}, {"start": 10, "end": 20}],
    ],
)
def test_rejects_corrupted_or_outside_source_edits(
    conn: sqlite3.Connection, spans: list[dict[str, float]]
) -> None:
    recording, _ = add_recording(conn, [])
    _save(conn, recording, spans)
    with pytest.raises(StageError, match="timeline"):
        apply_timeline(conn, recording, ORIGINAL)


def test_reset_uses_the_original_again(conn: sqlite3.Connection) -> None:
    recording, _ = add_recording(conn, [])
    assert apply_timeline(conn, recording, ORIGINAL) == ORIGINAL


@pytest.mark.parametrize("cleanup", [False, True], ids=["manual", "manual-and-cleanup"])
def test_preview_and_final_render_use_the_saved_cut(
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
    media: MediaFixtures,
    monkeypatch: pytest.MonkeyPatch,
    cleanup: bool,
) -> None:
    import shutil
    import threading

    from studio_worker.jobs.highlights import store_candidates
    from studio_worker.jobs.queue import Claim
    from studio_worker.pipeline.reels import previews, reels
    from studio_worker.pipeline.services import StageServices
    from studio_worker.pipeline.workdir import read_manifest, work_dir, write_json
    from studio_worker.runtime.settings import WorkerSettings
    from studio_worker.runtime.stages import StageContext
    from studio_worker.storage.store import LocalObjectStore

    monkeypatch.setenv("STUDIO_ALLOW_FALLBACK_FONT", "1")
    recording, stages = add_recording(conn, ["previews", "reels"])
    conn.execute("UPDATE recordings SET profile = 'single_video' WHERE id = ?", (recording,))
    ctx = StageContext(
        Claim(stages["previews"], recording, "previews", 1, "x"),
        WorkerSettings(worker_id="t", database_path=db_path, workspace_dir=tmp_path),
        tmp_path / recording,
        threading.Event(),
        lambda _p: None,
    )
    work = work_dir(ctx.workspace)
    shutil.copyfile(media.single_video, ctx.workspace / "video.mp4")
    shutil.copyfile(media.microphone, ctx.workspace / "clean.wav")
    highlight = {
        **ORIGINAL,
        "slug": "manual-cut",
        "title": "Střih",
        "hook": "Hook",
        "keywords": [],
        "start": 1.0,
        "end": 12.0,
        "segments": [{"start": 1.0, "end": 3.0}, {"start": 10.0, "end": 12.0}],
    }
    write_json(
        work / "probe.json",
        {"profile": "single_video", "sources": {"video": {"path": "video.mp4", "duration": 20}}},
    )
    write_json(work / "audio.json", {"path": "clean.wav"})
    write_json(
        work / "transcript.json",
        {
            "segments": [
                {
                    "words": [
                        {"text": "První", "start": 1.0, "end": 1.5, "probability": 0.99},
                        {"text": "druhá.", "start": 10.5, "end": 11.0, "probability": 0.99},
                    ]
                }
            ]
            if cleanup
            else []
        },
    )
    write_json(work / "highlights.validated.json", {"version": 1, "highlights": [highlight]})
    conn.execute(
        "INSERT INTO reel_timeline_edits VALUES (?,?,?,?)",
        (
            recording,
            "H01",
            source_signature(highlight),
            json.dumps(
                [{"start": 1, "end": 2.5}, {"start": 10.5, "end": 12}]
                if cleanup
                else [{"start": 1, "end": 1.5}, {"start": 10.5, "end": 11}]
            ),
        ),
    )
    store_candidates(conn, recording, [highlight], {})
    services = StageServices(store=LocalObjectStore(tmp_path / "store"), transcriber=lambda _r: [])
    previews(ctx, services)
    preview = read_manifest(ctx.workspace, "previews.json")["previews"][0]
    row = conn.execute(
        "SELECT playback_segments_json,segments_json FROM highlights WHERE recording_id = ?",
        (recording,),
    ).fetchone()
    expected = (
        [{"start": 1, "end": 1.6333333333333333}, {"start": 10.5, "end": 11.133333333333333}]
        if cleanup
        else [{"start": 1, "end": 1.5}, {"start": 10.5, "end": 11}]
    )
    assert json.loads(row["playback_segments_json"]) == expected
    assert json.loads(row["segments_json"]) == highlight["segments"]
    reels(ctx, services)
    final = read_manifest(ctx.workspace, "reels.json")["reels"][0]
    assert final["duration"] == preview["duration"]
    assert final["duration"] == pytest.approx(2.766666666666667 if cleanup else 2.5)
    assert final["segments"] == preview["segments"]
    assert [{"start": p["start"], "end": p["end"]} for p in final["segments"]] == expected
    assert final["segments"][1]["offset"] == pytest.approx(0.6333333333333333 if cleanup else 0.5)
