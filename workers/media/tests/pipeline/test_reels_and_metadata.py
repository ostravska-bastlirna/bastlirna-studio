"""Stages highlights, previews, reels, check and metadata (TASK-010)."""

from __future__ import annotations

import json
import shutil
import sqlite3
import threading
from pathlib import Path
from typing import Any

import pytest
from PIL import Image, ImageFont

from studio_worker.contracts.state_machine import STAGE_NAMES
from studio_worker.jobs.highlights import (
    caption_override,
    caption_signature,
    selected_ids,
    store_candidates,
    store_caption_track,
)
from studio_worker.jobs.queue import Claim
from studio_worker.pipeline.brand import Talk
from studio_worker.pipeline.captions import build_captions, build_edited_captions
from studio_worker.pipeline.check import _check_reel
from studio_worker.pipeline.editorial import highlights, validate_highlights
from studio_worker.pipeline.media import probe
from studio_worker.pipeline.metadata import build_cues, youtube_issues
from studio_worker.pipeline.reel_graphics import OUTRO_SECONDS, Part, _Painter, render_track
from studio_worker.pipeline.reels import FULL, PREVIEW, Quality, _render_reel, reels
from studio_worker.pipeline.registry import build_stages
from studio_worker.pipeline.render import Alignment
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import Segment
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import StageContext, StageError
from studio_worker.runtime.worker import Worker
from studio_worker.storage.objects import sha256_file
from studio_worker.storage.store import LocalObjectStore
from tests.jobs.conftest import add_recording, new_id
from tests.media_fixtures import MediaFixtures
from tests.pipeline.test_pipeline import PLANS, ROOMY, _create, _errors, _manifest, fake_transcriber

TALK = Talk(title="Meteostanice", speaker="Test", event="Bastlírna #12", date="5. 12. 2026")
FULL_PLAN = [
    *PLANS["camera_mic_screen"], "highlights", "previews", "render", "reels", "check", "metadata",
    "persist",
]  # fmt: skip


@pytest.mark.parametrize("quality", [PREVIEW, FULL], ids=["preview", "reel"])
def test_renders_twenty_caption_overlays(
    media: MediaFixtures, tmp_path: Path, fallback_font: None, quality: Quality
) -> None:
    ctx = StageContext(
        Claim("s", "r", "previews", 1, "x"),
        WorkerSettings(worker_id="t", database_path=tmp_path / "db.sqlite", workspace_dir=tmp_path),
        tmp_path,
        threading.Event(),
        lambda _p: None,
    )
    transcript = {
        "segments": [
            {"words": [{"text": "Test.", "start": i / 20, "end": (i + 1) / 20} for i in range(20)]}
        ]
    }
    highlight = _highlight("H01", "S0001", "S0020", 0, 1, selected=True)

    result = _render_reel(
        ctx,
        highlight,
        [("video", Alignment(media.single_video, 20, 0, 1))],
        transcript,
        media.microphone,
        TALK,
        quality,
    )

    assert result["captions"] == 20
    output = tmp_path / result["path"]
    info = probe(ctx, output, tmp_path / "probe.json")
    video = next(s for s in info["streams"] if s["codec_type"] == "video")
    audio = next(s for s in info["streams"] if s["codec_type"] == "audio")
    assert (video["width"], video["height"]) == ((540, 960) if quality is PREVIEW else (1080, 1920))
    # One second of speech plus the end card, audio padded to the same length.
    assert int(video["nb_frames"]) == round((1 + OUTRO_SECONDS) * 30)
    assert result["duration"] == pytest.approx(1 + OUTRO_SECONDS)
    assert audio["codec_name"] == "aac"


def _highlight(
    id_: str, first: str, last: str, start: float, end: float, *, selected: bool
) -> dict[str, Any]:
    return {
        "id": id_, "slug": f"pasaz-{id_.lower()}", "startSentenceId": first, "endSentenceId": last,
        "start": start, "end": end, "hook": "Meteostanice", "title": "Meteostanice",
        "caption": "Stavíme meteostanici.", "keywords": ["ESP32"], "selected": selected,
    }  # fmt: skip


@pytest.fixture
def fallback_font(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("STUDIO_ALLOW_FALLBACK_FONT", "1")


def test_reels_previews_check_metadata_and_persist(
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
    inputs = {
        "original_camera": [media.camera],
        "original_microphone": [media.microphone],
        "original_screen": [media.screen],
    }
    recording = _create(conn, store, "camera_mic_screen", inputs, plan=FULL_PLAN)
    work = tmp_path / "workspace" / recording / "work"
    work.mkdir(parents=True)
    (work / "highlights.json").write_text(json.dumps({"version": 1, "highlights": [
        _highlight("H01", "S0002", "S0003", 3.2, 7.8, selected=True),
        _highlight("H02", "S0001", "S0002", 0.5, 5.1, selected=False),
    ]}))  # fmt: skip
    (work / "chapters.json").write_text(
        json.dumps(
            {
                "version": 1,
                "chapters": [{"start": 0, "title": "Úvod"}, {"start": 5, "title": "Stavba"}],
            }
        )
    )
    settings = WorkerSettings(
        worker_id="t", database_path=db_path, workspace_dir=tmp_path / "workspace",
        heartbeat_seconds=0.5, lease_seconds=60, poll_seconds=5, reel_min_seconds=3, reel_max_seconds=15,
    )  # fmt: skip
    services = StageServices(store=LocalObjectStore(store), transcriber=fake_transcriber)
    worker = Worker(settings, stages=build_stages(services), probes=ROOMY)
    for _ in range(30):
        if not worker.run_once(conn, threading.Event()):
            break

    assert _errors(conn, recording) == []
    assert (
        conn.execute("SELECT status FROM recordings WHERE id = ?", (recording,)).fetchone()[0]
        == "COMPLETED"
    )
    workspace = tmp_path / "workspace"
    reels = _manifest(workspace, recording, "reels.json")["reels"]
    assert [r["id"] for r in reels] == ["H01"]
    reel = reels[0]
    assert (reel["width"], reel["height"]) == (1080, 1920)
    assert reel["layout"] == "screen_camera"
    assert reel["captions"] >= 1
    assert reel["max_caption_lines"] <= 2
    assert (workspace / recording / reel["path"]).exists()

    stored = conn.execute(
        "SELECT id, selected, preview_key FROM highlights WHERE recording_id = ? ORDER BY position",
        (recording,),
    ).fetchall()
    assert [(row["id"], row["selected"]) for row in stored] == [("H01", 1), ("H02", 0)]
    assert all(row["preview_key"].endswith(".mp4") for row in stored)

    previews = _manifest(workspace, recording, "previews.json")["previews"]
    assert [p["id"] for p in previews] == ["H01", "H02"]
    assert all((p["width"], p["height"]) == (540, 960) for p in previews)

    report = _manifest(workspace, recording, "check.json")
    assert report["reels"] == [{"id": "H01", "problems": []}]
    assert report["render"]["duration"] == pytest.approx(20.0, abs=0.1)

    meta = _manifest(workspace, recording, "metadata.json")
    assert meta["timeline"] == "video"
    assert [c["video_start"] for c in meta["chapters"]] == [0.0, 5.0]
    assert any("at least 3 chapters" in issue for issue in meta["youtube_issues"])
    output = workspace / recording / "output"
    srt = (output / "subtitles" / "lecture.cs.srt").read_text()
    assert "00:00:03,200 --> 00:00:05,100" in srt
    assert "meteostanici" in srt
    assert (output / "subtitles" / "lecture.cs.vtt").read_text().startswith("WEBVTT")
    assert (output / "metadata" / "chapters.txt").read_text() == "0:00 Úvod\n0:05 Stavba\n"

    rows = conn.execute(
        "SELECT kind, object_key, sha256 FROM artifacts WHERE recording_id = ? AND kind NOT LIKE 'original_%'",
        (recording,),
    ).fetchall()
    keys = {row[1].split("/", 2)[2]: row[0] for row in rows}
    assert keys["outputs/lecture/lecture.mp4"] == "lecture_video"
    assert keys["outputs/reels/h01-pasaz-h01.mp4"] == "reel"
    assert keys["previews/reels/h02-pasaz-h02.mp4"] == "preview"
    assert keys["outputs/subtitles/lecture.cs.srt"] == "subtitles_srt"
    assert keys["outputs/transcript/transcript.json"] == "transcript"
    assert keys["outputs/metadata/chapters.txt"] == "metadata"
    for _kind, key, sha in rows:
        stored = store / key
        assert stored.exists()
        assert sha256_file(stored) == sha


# --- units ------------------------------------------------------------------------------

TRANSCRIPT: dict[str, Any] = {
    "segments": [],
    "sentences": [
        {"id": "S0001", "start": 0.5, "end": 1.6, "text": "a", "firstWord": 0, "lastWord": 1},
        {"id": "S0002", "start": 3.2, "end": 40.0, "text": "b", "firstWord": 2, "lastWord": 4},
        {"id": "S0003", "start": 41.0, "end": 70.0, "text": "c", "firstWord": 5, "lastWord": 6},
    ],
}


def test_highlights_must_match_their_sentences() -> None:
    def check(item: dict[str, Any]) -> list[dict[str, Any]]:
        return validate_highlights(
            {"version": 1, "highlights": [item]}, TRANSCRIPT, min_seconds=30, max_seconds=60
        )

    snapped = check(_highlight("H01", "S0002", "S0002", 3.4, 39.8, selected=True))
    assert (snapped[0]["start"], snapped[0]["end"]) == (3.2, 40.0)
    with pytest.raises(StageError, match="do not match"):
        check(_highlight("H01", "S0002", "S0002", 10.0, 40.0, selected=True))
    with pytest.raises(StageError, match="unknown sentences"):
        check(_highlight("H01", "S0009", "S0002", 3.2, 40.0, selected=True))
    with pytest.raises(StageError, match="ends before"):
        check(_highlight("H01", "S0003", "S0002", 41.0, 40.0, selected=True))
    with pytest.raises(StageError, match="lasts"):
        check(_highlight("H01", "S0002", "S0003", 3.2, 70.0, selected=True))


def test_montage_validates_total_duration_and_rejects_overlaps() -> None:
    item = _highlight("H01", "S0001", "S0003", 0.5, 70.0, selected=True)
    item["segments"] = [
        {"startSentenceId": "S0001", "endSentenceId": "S0001", "start": 0.5, "end": 1.6},
        {"startSentenceId": "S0003", "endSentenceId": "S0003", "start": 41, "end": 70},
    ]
    data = {"version": 1, "highlights": [item]}
    assert len(validate_highlights(data, TRANSCRIPT, min_seconds=30, max_seconds=60)) == 1
    item["segments"][1] = item["segments"][0]
    with pytest.raises(StageError, match="overlap"):
        validate_highlights(data, TRANSCRIPT, min_seconds=1, max_seconds=60)


@pytest.mark.parametrize("quality", [PREVIEW, FULL], ids=["preview", "reel"])
def test_montage_renders_only_its_ranges(
    media: MediaFixtures, tmp_path: Path, fallback_font: None, quality: Quality
) -> None:
    ctx = StageContext(
        Claim("s", "r", "previews", 1, "x"),
        WorkerSettings(worker_id="t", database_path=tmp_path / "db.sqlite", workspace_dir=tmp_path),
        tmp_path,
        threading.Event(),
        lambda _p: None,
    )
    item = _highlight("H01", "S0001", "S0002", 1, 11, selected=True)
    item["segments"] = [
        {"startSentenceId": "S0001", "endSentenceId": "S0001", "start": 1, "end": 2},
        {"startSentenceId": "S0002", "endSentenceId": "S0002", "start": 10, "end": 11},
    ]
    clean = tmp_path / "clean.wav"
    shutil.copyfile(media.microphone, clean)
    (tmp_path / "work").mkdir(exist_ok=True)
    (tmp_path / "work" / "audio.json").write_text(json.dumps({"path": "clean.wav"}))
    result = _render_reel(
        ctx,
        item,
        [("video", Alignment(media.single_video, 20, 0, 1))],
        {"segments": []},
        clean,
        TALK,
        quality,
    )
    info = probe(ctx, tmp_path / result["path"], tmp_path / "montage-probe.json")
    assert result["duration"] == pytest.approx(2 + OUTRO_SECONDS)
    assert float(info["format"]["duration"]) == pytest.approx(2 + OUTRO_SECONDS, abs=0.07)
    assert [s["offset"] for s in result["segments"]] == [0, 1]
    # The first frame after the cut must expose the source picture,
    # rather than cover the lower image with a branded scan-line transition.
    track_folder = tmp_path / "work" / f"{quality.folder}-parts" / "H01-02"
    with Image.open(track_folder / "track-0000.png") as overlay:
        assert overlay.getchannel("A").getpixel((100, 1850)) == 0
    if quality is FULL:
        assert _check_reel(ctx, result, None) == []


def test_highlights_stage_fails_without_any_candidate(tmp_path: Path) -> None:
    work = tmp_path / "work"
    work.mkdir()
    (work / "transcript.json").write_text(json.dumps(TRANSCRIPT))
    (work / "highlights.json").write_text(json.dumps({"version": 1, "highlights": []}))
    settings = WorkerSettings(
        worker_id="t", database_path=tmp_path / "db.sqlite", workspace_dir=tmp_path
    )
    claim = Claim(
        stage_id="s", recording_id="r", name="highlights", attempt=1, lease_expires_at="x"
    )
    ctx = StageContext(claim, settings, tmp_path, threading.Event(), lambda _p: None)
    services = StageServices(store=LocalObjectStore(tmp_path / "store"), transcriber=lambda _r: [])

    with pytest.raises(StageError) as raised:
        highlights(ctx, services)

    assert raised.value.code == "no_highlights"
    assert raised.value.retryable is False
    assert not (work / "highlights.validated.json").exists()
    assert raised.value.message == "no clip candidates for reels"

    # The AI stage's reasons explain why there is nothing to cut.
    reasons = ["not enough strong moments for the requested montages", "no usable clip candidates"]
    (work / "ai.json").write_text(json.dumps({"version": 1, "review_reasons": reasons}))
    with pytest.raises(StageError) as raised:
        highlights(ctx, services)

    assert raised.value.message == (
        "no clip candidates for reels: not enough strong moments for the requested montages"
    )


def test_candidates_are_replaced_and_their_selection_read_back(
    conn: sqlite3.Connection,
) -> None:
    recording, _ = add_recording(conn, ["previews"])
    assert selected_ids(conn, recording) is None
    first = _highlight("H01", "S0002", "S0002", 3.2, 40.0, selected=True)
    second = _highlight("H02", "S0003", "S0003", 41.0, 70.0, selected=False)

    store_candidates(conn, recording, [first, second], {"H01": "k1"})
    assert selected_ids(conn, recording) == {"H01"}
    store_candidates(conn, recording, [second], {})

    rows = conn.execute("SELECT id FROM highlights WHERE recording_id = ?", (recording,))
    assert [row["id"] for row in rows] == ["H02"]
    assert selected_ids(conn, recording) == set()


def test_caption_edits_survive_renders_but_do_not_attach_to_a_different_cut(
    conn: sqlite3.Connection,
) -> None:
    recording, _ = add_recording(conn, ["previews"])
    highlight = _highlight("H01", "S0001", "S0002", 0, 40, selected=True)
    cues = [{"start": 0, "end": 2, "text": "Původní."}]
    store_caption_track(conn, recording, highlight, cues)
    assert caption_override(conn, recording, highlight) is None
    edited = [{"start": 0, "end": 2, "text": "Opravený."}]
    conn.execute(
        "UPDATE reel_captions SET cues_json = ?, edited_by = 'human' WHERE recording_id = ?",
        (json.dumps(edited), recording),
    )
    store_caption_track(conn, recording, highlight, cues)
    assert caption_override(conn, recording, highlight) == edited
    moved = {**highlight, "start": 10}
    assert caption_override(conn, recording, moved) is None
    store_caption_track(conn, recording, moved, cues)
    row = conn.execute(
        "SELECT signature, edited_by FROM reel_captions WHERE recording_id = ?", (recording,)
    ).fetchone()
    assert row["signature"] == caption_signature(moved)
    assert row["edited_by"] is None


def test_reels_follow_the_review_selection_and_fail_without_one(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    recording, stages = add_recording(conn, ["previews", "reels"])
    workspace = tmp_path / "ws" / recording
    (workspace / "work").mkdir(parents=True)
    candidate = _highlight("H01", "S0002", "S0002", 3.2, 40.0, selected=True)
    (workspace / "work" / "highlights.validated.json").write_text(
        json.dumps({"version": 1, "highlights": [candidate]})
    )
    store_candidates(conn, recording, [candidate], {})
    # An organizer deselected the AI's proposal in review.
    conn.execute("UPDATE highlights SET selected = 0 WHERE recording_id = ?", (recording,))
    settings = WorkerSettings(worker_id="t", database_path=db_path, workspace_dir=tmp_path / "ws")
    claim = Claim(
        stage_id=stages["reels"], recording_id=recording, name="reels", attempt=1,
        lease_expires_at="x",
    )  # fmt: skip
    ctx = StageContext(claim, settings, workspace, threading.Event(), lambda _p: None)
    services = StageServices(store=LocalObjectStore(tmp_path / "store"), transcriber=lambda _r: [])

    with pytest.raises(StageError) as raised:
        reels(ctx, services)

    assert raised.value.code == "no_reels_selected"
    assert raised.value.retryable is False


def test_captions_are_short_one_line_phrases_with_word_times() -> None:
    font = ImageFont.load_default(40)
    words = [
        {"text": t, "start": i * 0.3, "end": i * 0.3 + 0.25}
        for i, t in enumerate(
            [
                "Dnes",
                "si",
                "postavíme",
                "stanici",
                "s",
                "deskou",
                "ESP32",
                "a",
                "pak",
                "v",
                "ní",
                "změříme",
                "teplotu",
            ]
        )
    ]

    captions = build_captions(words, offset=0.0, font=font, max_width=420, keywords=["ESP32"])

    assert all(len(c.lines) == 1 for c in captions)
    for caption in captions:
        assert len(caption.times) == len(caption.tokens)
        assert list(caption.times) == sorted(caption.times)
        # At most four word groups; a one-letter word travels with the next word.
        assert len([t for t, _ in caption.tokens if t not in {"s", "a", "v"}]) <= 4
        for line in caption.lines:
            assert line[-1][0] not in {"s", "a", "v"}, "a one-letter word ended a line"
    flat = [token for c in captions for line in c.lines for token in line]
    assert ("ESP32", True) in flat
    assert all(c.end > c.start for c in captions)


def test_caption_edits_keep_adjacent_cues_separate_without_punctuation() -> None:
    font = ImageFont.load_default(40)
    captions = build_edited_captions(
        [
            {"start": 0, "end": 2, "text": "Ahoj"},
            {"start": 2, "end": 4, "text": "světe"},
            {"start": 4, "end": 6, "text": ""},
        ],
        font=font,
        max_width=420,
    )
    assert [(c.start, c.end) for c in captions] == [(0, 2), (2, 4)]
    assert [t for line in captions[0].lines for t, _ in line] == ["Ahoj"]


def test_youtube_chapter_rules() -> None:
    good = [
        {"title": "A", "video_start": 0.0},
        {"title": "B", "video_start": 60.0},
        {"title": "C", "video_start": 120.0},
    ]
    assert youtube_issues(good, 300.0) == []
    late = [{"title": "A", "video_start": 5.0}, *good[1:]]
    assert "the first chapter must start at 0:00" in youtube_issues(late, 300.0)
    short = [*good, {"title": "D", "video_start": 295.0}]
    assert any("shorter than" in issue for issue in youtube_issues(short, 300.0))


def test_subtitle_cues_follow_the_cut_video() -> None:
    transcript = {
        "segments": [{"words": [
            {"text": "Ahoj.", "start": 1.0, "end": 1.5},
            {"text": "Pryč.", "start": 3.0, "end": 3.5},
            {"text": "Dále.", "start": 6.0, "end": 6.5},
        ]}],
        "sentences": [
            {"id": "S0001", "firstWord": 0, "lastWord": 0},
            {"id": "S0002", "firstWord": 1, "lastWord": 1},
            {"id": "S0003", "firstWord": 2, "lastWord": 2},
        ],
    }  # fmt: skip
    segments = [Segment(0.0, 2.0, 2.0), Segment(5.0, 10.0, 4.0)]  # 2 s intro, cut 2..5

    cues = build_cues(transcript, segments)

    assert cues == [(3.0, 3.5, "Ahoj."), (5.0, 5.5, "Dále.")]


def test_stage_ids_exist_in_the_state_machine() -> None:
    assert set(FULL_PLAN) <= set(STAGE_NAMES)
    assert new_id() != new_id()


def test_captions_break_at_commas() -> None:
    font = ImageFont.load_default(40)
    words = [
        {"text": t, "start": i * 0.3, "end": i * 0.3 + 0.25}
        for i, t in enumerate(["Ahoj,", "dnes", "stavíme", "stanici."])
    ]
    captions = build_captions(words, offset=0.0, font=font, max_width=2000)
    assert [c.text for c in captions] == ["Ahoj,", "dnes stavíme stanici."]


def test_every_caption_word_appears_when_its_time_falls_between_frames(
    fallback_font: None,
) -> None:
    # Times from a real recording (part starting at 0.5 s). "Full", "fps," and
    # "megabit." start just after a frame boundary; rounding to the nearest frame put
    # their reveal one frame early, so they were never drawn.
    words = [
        {"text": text, "start": start, "end": end}
        for text, start, end in [
            ("vlastně", 5.6, 5.96), ("je", 5.96, 6.1), ("to", 6.1, 6.24),
            ("Full", 6.24, 6.56), ("HD,", 6.56, 6.82), ("30", 7.08, 7.48),
            ("fps,", 7.48, 7.98), ("50", 8.36, 8.88), ("megabit.", 8.88, 9.42),
        ]
    ]  # fmt: skip
    font = ImageFont.load_default(40)
    captions = build_captions(words, offset=0.5, font=font, max_width=2000)
    painter = _Painter("", TALK, captions, Part(layout="camera", speech=8.933, intro=False))

    revealed = [0] * len(captions)
    for frame in painter.change_frames():
        state = painter.state(frame)
        assert isinstance(state, tuple)
        if state[3] is not None:
            index, spoken = state[3]
            revealed[index] = max(revealed[index], spoken)

    assert [c.text for c in captions] == ["vlastně je to Full", "HD,", "30 fps,", "50 megabit."]
    assert revealed == [len(c.tokens) for c in captions]


def test_graphics_track_steps_through_states(tmp_path: Path, fallback_font: None) -> None:
    font = ImageFont.load_default(40)
    words = [
        {"text": t, "start": 0.5 + i * 0.3, "end": 0.5 + i * 0.3 + 0.25}
        for i, t in enumerate(["Ahoj", "světe", "bastlíři."])
    ]
    captions = build_captions(words, offset=0.0, font=font, max_width=900)
    part = Part(layout="camera", speech=4.0, intro=True, outro=OUTRO_SECONDS)

    track = render_track(tmp_path, title="Meteostanice", talk=TALK, captions=captions, part=part)

    lines = track.listing.read_text(encoding="utf-8").splitlines()
    durations = [float(line.split()[1]) for line in lines if line.startswith("duration")]
    assert sum(durations) == pytest.approx(part.duration, abs=1e-4)
    assert all(d > 0 for d in durations)
    # Typing, cursor, card, three words and the end card each add states.
    assert track.images > 20
    assert len(list(tmp_path.glob("track-*.png"))) == track.images
    assert 0 < track.max_caption_width <= 1080
