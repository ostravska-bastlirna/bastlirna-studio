"""Stages ingest → transcript end to end on the synthetic recordings (TASK-008)."""

from __future__ import annotations

import json
import sqlite3
import sys
import threading
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import pytest

from studio_worker.contracts.state_machine import STAGE_NAMES
from studio_worker.pipeline.registry import build_stages
from studio_worker.pipeline.services import StageServices, TranscribeRequest
from studio_worker.runtime.admission import Probes
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.worker import Worker
from studio_worker.storage.objects import sha256_file
from studio_worker.storage.store import LocalObjectStore
from tests.jobs.conftest import new_id, recording_status
from tests.media_fixtures import MediaFixtures

FRAME = 1 / 30
FAKE = Path(__file__).with_name("fake_transcriber.py")
ROOMY = Probes(
    free_disk=lambda _p: 10**12,
    workspace_size=lambda _p: 0,
    available_memory=lambda: 10**10,
    load_per_cpu=lambda: 0.1,
)
PLANS = {
    "camera_mic": ["ingest", "join", "probe", "proxy", "audio", "sync", "transcript"],
    "camera_mic_screen": ["ingest", "join", "probe", "proxy", "audio", "sync", "transcript"],
    "single_video": ["ingest", "join", "probe", "proxy", "audio", "transcript"],
}


def fake_transcriber(request: TranscribeRequest) -> Sequence[str]:
    return [
        sys.executable,
        str(FAKE),
        "--output",
        str(request.output),
        "--language",
        request.language,
    ]


def _create(
    conn: sqlite3.Connection,
    store_root: Path,
    profile: str,
    inputs: Mapping[str, Sequence[Path]],
    plan: Sequence[str] | None = None,
    mode: str = "review",
) -> str:
    recording_id = new_id()
    payload = {
        "language": "cs",
        "vocabulary": ["ESP32"],
        "profile": profile,
        "speakerName": "Jana Nováková",
        "mode": mode,
        "outputs": ["lecture_video", "reels", "transcript", "subtitles", "youtube_metadata"],
    }
    conn.execute(
        "INSERT INTO recordings (id, status, profile, mode, input_json, created_by, created_at, "
        "updated_at) VALUES (?, 'QUEUED', ?, ?, ?, 'test', '2026-11-28T10:00:00.000Z', "
        "'2026-11-28T10:00:00.000Z')",
        (recording_id, profile, mode, json.dumps(payload)),
    )
    for name in plan or PLANS[profile]:
        conn.execute(
            "INSERT INTO stages (id, recording_id, name, ordinal, status, max_attempts, "
            "pipeline_version) VALUES (?, ?, ?, ?, 'pending', 1, 'test')",
            (new_id(), recording_id, name, STAGE_NAMES.index(name)),
        )
    store = LocalObjectStore(store_root)
    for kind, paths in inputs.items():
        role = kind.removeprefix("original_")
        for index, path in enumerate(paths, start=1):
            key = (
                f"recordings/{recording_id}/originals/{role}/part-{index:02d}{path.suffix.lower()}"
            )
            store.upload(key, path, content_type="application/octet-stream")
            conn.execute(
                "INSERT INTO artifacts (id, recording_id, kind, object_key, sha256, size_bytes, "
                "content_type, created_at) VALUES (?, ?, ?, ?, ?, ?, 'application/octet-stream', "
                "'2026-11-28T10:00:00.000Z')",
                (new_id(), recording_id, kind, key, sha256_file(path), path.stat().st_size),
            )
    return recording_id


def _process(conn: sqlite3.Connection, db_path: Path, tmp_path: Path, store_root: Path) -> Path:
    settings = WorkerSettings(
        worker_id="pipeline-test",
        database_path=db_path,
        workspace_dir=tmp_path / "workspace",
        heartbeat_seconds=0.5,
        lease_seconds=60,
        poll_seconds=5,
    )
    services = StageServices(store=LocalObjectStore(store_root), transcriber=fake_transcriber)
    worker = Worker(settings, stages=build_stages(services), probes=ROOMY)
    stop = threading.Event()
    for _ in range(20):
        if not worker.run_once(conn, stop):
            break
    return settings.workspace_dir


def _manifest(workspace: Path, recording_id: str, name: str) -> dict[str, Any]:
    data: dict[str, Any] = json.loads((workspace / recording_id / "work" / name).read_text())
    return data


def _keep_workspace(conn: sqlite3.Connection, recording_id: str) -> None:
    # A trailing pending stage keeps the recording active, so its workspace stays for checks.
    conn.execute(
        "INSERT INTO stages (id, recording_id, name, ordinal, status, max_attempts, "
        "pipeline_version) VALUES (?, ?, 'review', ?, 'pending', 1, 'test')",
        (new_id(), recording_id, STAGE_NAMES.index("review")),
    )


def _errors(conn: sqlite3.Connection, recording_id: str) -> list[str]:
    rows = conn.execute(
        "SELECT name, json_extract(error_json, '$.code') FROM stages "
        "WHERE recording_id = ? AND status = 'failed'",
        (recording_id,),
    ).fetchall()
    return [f"{name}:{code}" for name, code in rows]


def test_camera_microphone_and_screen(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    store = tmp_path / "store"
    recording = _create(
        conn,
        store,
        "camera_mic_screen",
        {
            "original_camera": [media.camera],
            "original_microphone": [media.microphone],
            "original_screen": [media.screen],
        },
    )
    _keep_workspace(conn, recording)

    workspace = _process(conn, db_path, tmp_path, store)

    assert _errors(conn, recording) == []
    assert recording_status(conn, recording) == "AWAITING_REVIEW"
    sync = _manifest(workspace, recording, "sync.json")["sources"]
    camera, screen = sync["camera"], sync["screen"]
    assert camera["confidence"] == "high"
    assert camera["offset"] == pytest.approx(media.camera_truth.offset, abs=FRAME)
    assert camera["scale"] == pytest.approx(media.camera_truth.scale, abs=1e-4)
    assert screen["confidence"] == "high"
    assert screen["offset"] == pytest.approx(media.screen_truth.offset, abs=FRAME)

    audio = _manifest(workspace, recording, "audio.json")
    assert abs(audio["residual_ms"]) <= 1.0
    assert audio["output_lufs"] == pytest.approx(-14, abs=1.5)
    assert set(_manifest(workspace, recording, "proxy.json")["proxies"]) == {"camera", "screen"}

    transcript = _manifest(workspace, recording, "transcript.json")
    assert [s["text"] for s in transcript["sentences"]] == [
        "Ahoj všichni.",
        "Dnes postavíme meteostanici",
        "z ESP32.",
    ]
    assert transcript["sentences"][2]["firstWord"] == 5


def test_split_recordings_are_joined_and_still_in_sync(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    store = tmp_path / "store"
    recording = _create(
        conn,
        store,
        "camera_mic",
        {
            "original_camera": list(media.camera_parts),
            "original_microphone": list(media.microphone_parts),
        },
    )
    _keep_workspace(conn, recording)

    workspace = _process(conn, db_path, tmp_path, store)

    assert _errors(conn, recording) == []
    joined = _manifest(workspace, recording, "join.json")["sources"]
    assert joined["camera"].startswith("work/joined-camera")
    assert joined["microphone"].startswith("work/joined-microphone")
    camera = _manifest(workspace, recording, "sync.json")["sources"]["camera"]
    assert camera["offset"] == pytest.approx(media.camera_truth.offset, abs=FRAME)
    assert "screen" not in _manifest(workspace, recording, "sync.json")["sources"]


def test_single_video_with_embedded_audio(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    store = tmp_path / "store"
    recording = _create(conn, store, "single_video", {"original_video": [media.single_video]})
    _keep_workspace(conn, recording)

    workspace = _process(conn, db_path, tmp_path, store)

    assert _errors(conn, recording) == []
    assert _manifest(workspace, recording, "audio.json")["source_role"] == "video"
    assert not (workspace / recording / "work" / "sync.json").exists()
    assert _manifest(workspace, recording, "transcript.json")["sentences"]


def test_silent_screen_gets_no_confidence(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    store = tmp_path / "store"
    recording = _create(
        conn,
        store,
        "camera_mic_screen",
        {
            "original_camera": [media.camera],
            "original_microphone": [media.microphone],
            "original_screen": [media.screen_silent],
        },
    )
    _keep_workspace(conn, recording)

    workspace = _process(conn, db_path, tmp_path, store)

    sync = _manifest(workspace, recording, "sync.json")["sources"]
    assert sync["camera"]["confidence"] == "high"
    assert sync["screen"] == {
        "method": "none",
        "offset": None,
        "scale": None,
        "drift_ppm": None,
        "confidence": "none",
        "reason": "no audio track",
    }


def test_corrupt_input_fails_at_probe_without_retry(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    store = tmp_path / "store"
    recording = _create(
        conn,
        store,
        "camera_mic",
        {"original_camera": [media.corrupt], "original_microphone": [media.microphone]},
    )

    _process(conn, db_path, tmp_path, store)

    assert _errors(conn, recording) == ["probe:invalid_input"]
    assert recording_status(conn, recording) == "FAILED"


def test_missing_required_input_fails_at_ingest(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    store = tmp_path / "store"
    recording = _create(conn, store, "camera_mic", {"original_camera": [media.camera]})

    _process(conn, db_path, tmp_path, store)

    assert _errors(conn, recording) == ["ingest:invalid_input"]


def _upload(
    conn: sqlite3.Connection,
    store_root: Path,
    recording_id: str,
    role: str,
    paths: Sequence[Path],
    *,
    size_offset: int = 0,
) -> list[str]:
    """Register parts the way the web app does after tusd finished them."""
    store = LocalObjectStore(store_root)
    keys = []
    for part, path in enumerate(paths, start=1):
        upload_id = new_id()
        extension = path.suffix.lower().removeprefix(".")
        key = f"recordings/{recording_id}/originals/{role}/part-{part:02d}-{upload_id.lower()}.{extension}"
        store.upload(key, path, content_type="application/octet-stream")
        conn.execute(
            "INSERT INTO uploads (id, recording_id, role, part, object_key, file_name, extension, "
            "size_bytes, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, "
            "?, 'uploaded', 'test', '2026-11-28T10:00:00.000Z', '2026-11-28T10:00:00.000Z')",
            (upload_id, recording_id, role, part, key, path.name, extension,
             path.stat().st_size + size_offset),
        )  # fmt: skip
        keys.append(key)
    return keys


def test_uploaded_parts_become_checksummed_originals(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    store = tmp_path / "store"
    recording = _create(conn, store, "camera_mic", {}, plan=["ingest", "join", "probe"])
    cameras = _upload(conn, store, recording, "camera", list(media.camera_parts))
    (microphone,) = _upload(conn, store, recording, "microphone", [media.microphone])
    _keep_workspace(conn, recording)

    workspace = _process(conn, db_path, tmp_path, store)

    assert _errors(conn, recording) == []
    rows = conn.execute(
        "SELECT kind, object_key, sha256, size_bytes, content_type FROM artifacts "
        "WHERE recording_id = ? ORDER BY object_key",
        (recording,),
    ).fetchall()
    expected = [*zip(cameras, media.camera_parts, strict=True), (microphone, media.microphone)]
    assert [tuple(row) for row in rows] == [
        (
            "original_camera" if "/camera/" in key else "original_microphone",
            key,
            sha256_file(path),
            path.stat().st_size,
            "video/mp4" if path.suffix == ".mp4" else "audio/wav",
        )
        for key, path in sorted(expected)
    ]
    sources = _manifest(workspace, recording, "ingest.json")["sources"]
    assert len(sources["camera"]) == len(media.camera_parts)


def test_uploaded_part_with_a_different_size_is_rejected(
    media: MediaFixtures, conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    store = tmp_path / "store"
    recording = _create(conn, store, "camera_mic", {}, plan=["ingest"])
    _upload(conn, store, recording, "camera", [media.camera], size_offset=1)
    _upload(conn, store, recording, "microphone", [media.microphone])

    _process(conn, db_path, tmp_path, store)

    assert _errors(conn, recording) == ["ingest:invalid_input"]
