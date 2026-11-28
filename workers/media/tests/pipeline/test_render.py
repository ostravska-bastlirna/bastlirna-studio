"""Headless render (TASK-009): lip sync after cuts and drift, layout, intro, chapters."""

from __future__ import annotations

import json
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from studio_worker.jobs.queue import Claim
from studio_worker.pipeline.render import render
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import (
    build_segments,
    keep_ranges,
    map_chapters,
    to_video_time,
    validate_decisions,
)
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import StageContext, StageError
from studio_worker.storage.store import LocalObjectStore

FPS = 30
OFFSET, SCALE = 1.5, 1.01  # 1 % drift: without drift handling marker 2 is 140 ms late
CAMERA_MARKS = (4.0, 14.0)
MAIN_MARKS = tuple(OFFSET + c * SCALE for c in CAMERA_MARKS)  # 5.54, 15.64

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg required")


def _ffmpeg(*args: str) -> None:
    subprocess.run(  # noqa: S603 - fixed argument list
        [shutil.which("ffmpeg") or "ffmpeg", "-v", "error", "-y", *args], check=True, timeout=300
    )


def _decision(
    id_: str, type_: str, start: float, end: float, status: str = "approved", source: str = "ai"
) -> dict[str, Any]:
    return {
        "id": id_,
        "type": type_,
        "start": start,
        "end": end,
        "reason": "test",
        "source": source,
        "status": status,
    }


DECISIONS = [
    _decision("E001", "trim", 0.0, 2.0),
    _decision("E002", "slip", 9.0, 11.0),
    _decision("E003", "trim", 12.0, 13.0, status="rejected"),
    _decision("E004", "pause", 16.0, 16.5, source="auto"),
    _decision("E005", "keep", 15.9, 17.0),
]


@pytest.fixture(scope="module")
def sources(tmp_path_factory: pytest.TempPathFactory) -> dict[str, Path]:
    root = tmp_path_factory.mktemp("render-sources")
    flashes = "+".join(f"between(t,{c},{c + 0.07})" for c in CAMERA_MARKS)
    camera = root / "camera.mp4"
    _ffmpeg("-f", "lavfi", "-i", f"color=black:s=1280x720:r={FPS}:d=20,"
            f"drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='{flashes}'",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(camera))  # fmt: skip
    beeps = "+".join(f"between(t,{m:.3f},{m + 0.07:.3f})" for m in MAIN_MARKS)
    clean = root / "audio_clean.wav"
    _ffmpeg("-f", "lavfi", "-i",
            f"aevalsrc=exprs='0.5*sin(2*PI*1000*t)*({beeps})+0.002*(random(0)-0.5)':s=48000:d=20",
            "-ac", "1", "-c:a", "pcm_s16le", str(clean))  # fmt: skip
    screen = root / "screen.mp4"
    _ffmpeg("-f", "lavfi", "-i", f"color=c=0x2060a0:s=1280x720:r={FPS}:d=20",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(screen))  # fmt: skip
    intro = root / "intro.mp4"
    _ffmpeg("-f", "lavfi", "-i", "color=c=0x102030:s=1280x720:r=25:d=2",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(intro))  # fmt: skip
    return {"camera": camera, "clean": clean, "screen": screen, "intro": intro}


def _workspace(
    tmp_path: Path,
    sources: dict[str, Path],
    *,
    screen_confidence: str | None = None,
    intro: bool = False,
) -> StageContext:
    workspace = tmp_path / "ws"
    work = workspace / "work"
    (workspace / "originals").mkdir(parents=True)
    work.mkdir()
    shutil.copy(sources["camera"], workspace / "originals" / "camera.mp4")
    shutil.copy(sources["clean"], work / "audio_clean.wav")
    probe_sources: dict[str, Any] = {
        "camera": {
            "path": "originals/camera.mp4",
            "duration": 20.0,
            "has_audio": False,
            "has_video": True,
        },
        "microphone": {
            "path": "work/audio_clean.wav",
            "duration": 20.0,
            "has_audio": True,
            "has_video": False,
        },
    }
    sync: dict[str, Any] = {"camera": {"offset": OFFSET, "scale": SCALE, "confidence": "high"}}
    profile = "camera_mic"
    if screen_confidence is not None:
        shutil.copy(sources["screen"], workspace / "originals" / "screen.mp4")
        probe_sources["screen"] = {
            "path": "originals/screen.mp4",
            "duration": 20.0,
            "has_audio": True,
            "has_video": True,
        }
        sync["screen"] = {
            "offset": 0.8 if screen_confidence != "none" else None,
            "scale": 1.0,
            "confidence": screen_confidence,
        }
        profile = "camera_mic_screen"
    if intro:
        (work / "brand").mkdir()
        shutil.copy(sources["intro"], work / "brand" / "intro.mp4")
    (work / "probe.json").write_text(json.dumps({"profile": profile, "sources": probe_sources}))
    (work / "audio.json").write_text(
        json.dumps({"source_role": "microphone", "path": "work/audio_clean.wav"})
    )
    (work / "sync.json").write_text(json.dumps({"sources": sync}))
    (work / "edit_decisions.json").write_text(json.dumps({"version": 1, "decisions": DECISIONS}))
    (work / "chapters.json").write_text(
        json.dumps(
            {
                "version": 1,
                "chapters": [{"start": 0, "title": "Úvod"}, {"start": 10, "title": "Meteostanice"}],
            }
        )
    )
    settings = WorkerSettings(worker_id="t", database_path=tmp_path / "db", workspace_dir=tmp_path)
    claim = Claim(stage_id="s", recording_id="r", name="render", attempt=1, lease_expires_at="x")
    return StageContext(claim, settings, workspace, threading.Event(), lambda _p: None)


def _services(tmp_path: Path) -> StageServices:
    return StageServices(store=LocalObjectStore(tmp_path / "store"), transcriber=lambda _r: [])


def _flash_times(video: Path) -> list[float]:
    raw = subprocess.run(  # noqa: S603 - fixed argument list
        [shutil.which("ffmpeg") or "ffmpeg", "-v", "error", "-i", str(video), "-vf", "scale=16:9,format=gray",
         "-f", "rawvideo", "-"], capture_output=True, check=True, timeout=120,
    ).stdout  # fmt: skip
    frames = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 16 * 9).mean(axis=1)
    bright = np.where(frames > 128)[0]
    onsets = [int(i) for i in bright if i - 1 not in set(bright.tolist())]
    return [i / FPS for i in onsets]


def _beep_times(video: Path) -> list[float]:
    raw = subprocess.run(  # noqa: S603 - fixed argument list
        [shutil.which("ffmpeg") or "ffmpeg", "-v", "error", "-i", str(video), "-ac", "1", "-ar", "8000",
         "-f", "f32le", "-"], capture_output=True, check=True, timeout=120,
    ).stdout  # fmt: skip
    samples = np.frombuffer(raw, dtype=np.float32)
    rms = np.sqrt(np.mean(samples[: len(samples) // 40 * 40].reshape(-1, 40) ** 2, axis=1))  # 5 ms
    loud = np.where(rms > 0.1)[0]
    return [i * 0.005 for i in loud if i - 1 not in set(loud.tolist())]


def test_lip_sync_survives_cuts_and_drift(tmp_path: Path, sources: dict[str, Path]) -> None:
    ctx = _workspace(tmp_path, sources)

    render(ctx, _services(tmp_path))

    result = json.loads((ctx.workspace / "work" / "render.json").read_text())
    output = ctx.workspace / result["output"]
    assert result["duration"] == pytest.approx(16.0, abs=1 / FPS)
    flashes, beeps = _flash_times(output), _beep_times(output)
    # Kept main ranges [2, 9] and [11, 20]: markers at main 5.54 and 15.64 land at 3.54 and 11.64.
    expected = [m - 2.0 if m < 9 else m - 4.0 for m in MAIN_MARKS]
    assert len(flashes) == len(beeps) == 2
    for flash, beep, target in zip(flashes, beeps, expected, strict=True):
        assert flash == pytest.approx(target, abs=1 / FPS)
        assert beep == pytest.approx(target, abs=0.015)
        assert abs(flash - beep) <= 1 / FPS
    assert [c["title"] for c in result["chapters"]] == ["Úvod", "Meteostanice"]
    assert [c["video_start"] for c in result["chapters"]] == [0.0, 7.0]
    assert result["layout"] == "camera"


def test_intro_shifts_everything_and_keeps_sync(tmp_path: Path, sources: dict[str, Path]) -> None:
    ctx = _workspace(tmp_path, sources, intro=True)

    render(ctx, _services(tmp_path))

    result = json.loads((ctx.workspace / "work" / "render.json").read_text())
    output = ctx.workspace / result["output"]
    assert result["intro_duration"] == pytest.approx(2.0, abs=1 / FPS)
    assert result["duration"] == pytest.approx(18.0, abs=1 / FPS)
    flashes, beeps = _flash_times(output), _beep_times(output)
    assert flashes[0] == pytest.approx(MAIN_MARKS[0] - 2.0 + 2.0, abs=1 / FPS)
    assert all(abs(f - b) <= 1 / FPS for f, b in zip(flashes, beeps, strict=True))
    assert result["chapters"][0]["video_start"] == pytest.approx(2.0, abs=1 / FPS)


def test_screen_and_camera_layout(tmp_path: Path, sources: dict[str, Path]) -> None:
    ctx = _workspace(tmp_path, sources, screen_confidence="high")

    render(ctx, _services(tmp_path))

    result = json.loads((ctx.workspace / "work" / "render.json").read_text())
    assert result["layout"] == "screen_camera"
    assert result["check"]["duration"] == pytest.approx(16.0, abs=0.1)


def test_unsynchronized_screen_is_refused(tmp_path: Path, sources: dict[str, Path]) -> None:
    ctx = _workspace(tmp_path, sources, screen_confidence="none")

    with pytest.raises(StageError) as error:
        render(ctx, _services(tmp_path))
    assert error.value.code == "sync_unconfirmed"


# --- timeline units -------------------------------------------------------------------


def test_keep_ranges_apply_only_approved_cuts_and_respect_keep() -> None:
    assert keep_ranges(DECISIONS, 20.0) == [(2.0, 9.0), (11.0, 20.0)]


def test_keep_ranges_merge_overlaps_and_quantize_to_frames() -> None:
    cuts = [_decision("E001", "trim", 1.001, 3.0), _decision("E002", "tech", 2.5, 4.0)]

    assert keep_ranges(cuts, 10.017) == [(0.0, 1.0), (4.0, 10.0)]


def test_cutting_everything_is_an_error() -> None:
    with pytest.raises(StageError):
        keep_ranges([_decision("E001", "trim", 0.0, 10.0)], 10.0)


def test_video_time_mapping_and_chapters() -> None:
    segments = build_segments([(2.0, 9.0), (11.0, 20.0)], intro_duration=5.5)

    assert to_video_time(2.0, segments) == 5.5
    assert to_video_time(10.0, segments) == 12.5  # inside a cut: next kept frame
    assert to_video_time(25.0, segments) is None
    chapters = map_chapters(
        [{"start": 9.5, "title": "B"}, {"start": 0, "title": "A"}, {"start": 1, "title": "dup"}],
        segments,
    )
    assert [(c["title"], c["video_start"]) for c in chapters] == [("A", 5.5), ("B", 12.5)]


def test_decisions_are_validated() -> None:
    with pytest.raises(StageError, match="outside"):
        validate_decisions(
            {"version": 1, "decisions": [_decision("E001", "trim", 5.0, 30.0)]}, 10.0
        )
    with pytest.raises(StageError, match="duplicate"):
        validate_decisions(
            {
                "version": 1,
                "decisions": [_decision("E001", "trim", 1, 2), _decision("E001", "trim", 3, 4)],
            },
            10.0,
        )
    with pytest.raises(StageError, match="contract"):
        validate_decisions({"version": 1, "decisions": [_decision("E001", "delete", 1, 2)]}, 10.0)
