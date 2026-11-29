"""Stages layout and brand (TASK-016): composition, intro/outro and the lower third."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from studio_worker.contracts.state_machine import STAGE_NAMES
from studio_worker.pipeline.brand import (
    INTRO_SECONDS,
    OUTRO_SECONDS,
    Talk,
    czech_date,
    intro_frames,
    lower_third,
    outro_frames,
    wrap,
)
from studio_worker.pipeline.captions import load_font
from studio_worker.pipeline.composition import HEIGHT, WIDTH, plan_layout
from studio_worker.pipeline.media import duration_of
from studio_worker.pipeline.registry import build_stages
from studio_worker.pipeline.services import StageServices
from studio_worker.storage.store import LocalObjectStore
from tests.media_fixtures import MediaFixtures
from tests.pipeline.test_pipeline import (
    PLANS,
    _create,
    _errors,
    _manifest,
    _process,
    fake_transcriber,
)

TALK = Talk(
    title="Jak jsem postavil meteostanici z ESP32 a proč mi to trvalo tři roky",
    speaker="Jana Nováková",
    event="Bastlírna #3",
    date="20. 1. 2027",
)


@pytest.fixture
def fallback_font(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STUDIO_ALLOW_FALLBACK_FONT", "1")


def test_every_planned_stage_is_registered() -> None:
    # `review` is the organizer's step (approve_review), not a worker stage.
    services = StageServices(
        store=LocalObjectStore(Path("/nonexistent")), transcriber=fake_transcriber
    )
    assert set(STAGE_NAMES) - {"review"} <= set(build_stages(services))


def test_layouts_keep_every_box_on_the_canvas() -> None:
    for roles in (["camera"], ["video"], ["screen", "camera"]):
        layout = plan_layout(roles)
        boxes = [*layout["boxes"].values(), layout["lower_third"]["box"]]
        for x, y, w, h in boxes:
            assert x >= 0 and y >= 0 and x + w <= WIDTH and y + h <= HEIGHT
    assert plan_layout(["screen", "camera"])["layout"] == "screen_camera"
    assert plan_layout(["video"])["layout"] == "camera"


def test_czech_date_and_wrapping(fallback_font: None) -> None:
    assert czech_date("2027-01-20") == "20. 1. 2027"
    font = load_font(20, "Regular")
    lines = wrap(TALK.title, font, 200, 2)
    assert len(lines) == 2
    assert lines[-1].endswith("…")
    assert all(font.getlength(line) <= 200 for line in lines)
    assert wrap("krátký", font, 400, 2) == ["krátký"]


def test_intro_and_outro_last_exactly_their_length(fallback_font: None) -> None:
    for frames, seconds in (
        (intro_frames(TALK), INTRO_SECONDS),
        (outro_frames(TALK), OUTRO_SECONDS),
    ):
        assert sum(duration for _, duration in frames) == pytest.approx(seconds)
        assert all(image.size == (WIDTH, HEIGHT) for image, _ in frames)


def test_lower_third_fits_its_box(fallback_font: None) -> None:
    image = lower_third(TALK, 384, 120)
    assert image.size == (384, 120)
    # 1 px #1C5A72 frame, #0B1219 surface (brand manual).
    assert image.convert("RGB").getpixel((0, 60)) == (0x1C, 0x5A, 0x72)
    assert image.convert("RGB").getpixel((200, 110)) == (0x0B, 0x12, 0x19)


def test_lecture_gets_intro_outro_and_lower_third(
    media: MediaFixtures,
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
    fallback_font: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Keep the workspace of the completed recording so its manifests can be inspected.
    monkeypatch.setattr(
        "studio_worker.runtime.worker.remove_recording_workspace", lambda *_args: None
    )
    store = tmp_path / "store"
    plan = [*PLANS["camera_mic"], "layout", "brand", "render"]
    recording = _create(
        conn,
        store,
        "camera_mic",
        {"original_camera": [media.camera], "original_microphone": [media.microphone]},
        plan=plan,
    )
    conn.execute(
        "UPDATE recordings SET input_json = json_set(input_json, '$.talkTitle', ?, "
        "'$.eventName', 'Bastlírna #3', '$.eventDate', '2027-01-20') WHERE id = ?",
        ("Meteostanice z ESP32", recording),
    )
    workspace = _process(conn, db_path, tmp_path, store)

    assert _errors(conn, recording) == []
    layout = _manifest(workspace, recording, "layout.json")
    assert layout["layout"] == "camera"
    rendered = _manifest(workspace, recording, "render.json")
    assert rendered["intro_duration"] == pytest.approx(INTRO_SECONDS)
    assert rendered["outro_duration"] == pytest.approx(OUTRO_SECONDS)
    assert rendered["lower_third"] is True
    main = json.loads((workspace / recording / "work" / "probe-clean.json").read_text())
    assert rendered["duration"] == pytest.approx(
        duration_of(main) + INTRO_SECONDS + OUTRO_SECONDS, abs=0.1
    )
    assert (workspace / recording / "output" / "lecture.mp4").exists()
