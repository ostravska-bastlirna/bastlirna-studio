"""Stages ingest, join, probe and proxy: get validated, joined sources and analysis proxies.

Manifests (work/*.json) store paths relative to the recording workspace.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from studio_worker.ids import new_ulid
from studio_worker.jobs.db import connect, iso, utcnow
from studio_worker.paths import safe_join
from studio_worker.pipeline.media import duration_of, ffmpeg, probe, stream
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_manifest
from studio_worker.runtime.stages import StageContext, StageError
from studio_worker.storage.objects import ChecksumMismatchError

ROLE_BY_KIND = {
    "original_camera": "camera",
    "original_microphone": "microphone",
    "original_screen": "screen",
    "original_video": "video",
}
REQUIRED_ROLES: dict[str, tuple[str, ...]] = {
    "camera_mic": ("camera", "microphone"),
    "camera_mic_screen": ("camera", "microphone", "screen"),
    "single_video": ("video",),
}
VIDEO_ROLES = ("camera", "screen", "video")
_EXTENSION = re.compile(r"\.([a-z0-9]{1,5})$")
PROXY_HEIGHT = 720
_PLACEHOLDERS = ", ".join("?" for _ in ROLE_BY_KIND)
# Placeholders only; no value is interpolated into the SQL text.
_ORIGINALS_QUERY = (
    "SELECT kind, object_key, sha256 FROM artifacts "  # noqa: S608
    "WHERE recording_id = ? AND available = 1 "
    f"AND kind IN ({_PLACEHOLDERS}) ORDER BY kind, object_key"
)
# Parts uploaded through tusd (web app). Their SHA-256 is computed on the first download
# and stored as an `original_*` artifact, so retries verify against it.
_UPLOADS_QUERY = (
    "SELECT role, object_key, size_bytes, extension FROM uploads "
    "WHERE recording_id = ? AND status = 'uploaded' ORDER BY role, part"
)
_REGISTER_ORIGINAL = """
INSERT INTO artifacts (id, recording_id, stage_id, kind, object_key, sha256, size_bytes,
                       content_type, available, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
ON CONFLICT (object_key) DO NOTHING
"""
CONTENT_TYPES = {
    "mp4": "video/mp4",
    "m4v": "video/mp4",
    "mov": "video/quicktime",
    "mkv": "video/x-matroska",
    "webm": "video/webm",
    "wav": "audio/wav",
    "flac": "audio/flac",
    "mp3": "audio/mpeg",
    "m4a": "audio/mp4",
}
PROXY_FPS = 30


def _relative(ctx: StageContext, path: Path) -> str:
    return str(path.relative_to(ctx.workspace))


def _resolve(ctx: StageContext, relative: str) -> Path:
    return safe_join(ctx.workspace, *relative.split("/"))


def recording_profile(ctx: StageContext) -> tuple[str, dict[str, Any]]:
    import json

    conn = connect(ctx.settings.database_path)
    try:
        row = conn.execute(
            "SELECT profile, input_json FROM recordings WHERE id = ?", (ctx.claim.recording_id,)
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise StageError("recording_missing", "recording no longer exists", retryable=False)
    data: dict[str, Any] = json.loads(row["input_json"])
    return str(row["profile"]), data


@dataclass(frozen=True)
class _Original:
    role: str
    key: str
    sha256: str | None
    size_bytes: int | None
    extension: str | None


def _originals(ctx: StageContext) -> list[_Original]:
    conn = connect(ctx.settings.database_path)
    try:
        registered = conn.execute(
            _ORIGINALS_QUERY, (ctx.claim.recording_id, *ROLE_BY_KIND)
        ).fetchall()
        uploaded = conn.execute(_UPLOADS_QUERY, (ctx.claim.recording_id,)).fetchall()
    finally:
        conn.close()
    found = {
        row["object_key"]: _Original(
            ROLE_BY_KIND[row["kind"]], row["object_key"], row["sha256"], None, None
        )
        for row in registered
    }
    for row in uploaded:
        if row["object_key"] not in found:
            found[row["object_key"]] = _Original(
                row["role"], row["object_key"], None, row["size_bytes"], row["extension"]
            )
    # Keys embed a zero-padded part number, so key order is part order within a role.
    return sorted(found.values(), key=lambda item: (item.role, item.key))


def _register(ctx: StageContext, original: _Original, sha256: str, size_bytes: int) -> None:
    if original.size_bytes is not None and size_bytes != original.size_bytes:
        raise StageError(
            "invalid_input",
            f"{original.role} part size differs from the finished upload",
            retryable=False,
        )
    kind = next(kind for kind, role in ROLE_BY_KIND.items() if role == original.role)
    content_type = CONTENT_TYPES.get(original.extension or "", "application/octet-stream")
    conn = connect(ctx.settings.database_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            _REGISTER_ORIGINAL,
            (new_ulid(), ctx.claim.recording_id, ctx.claim.stage_id, kind, original.key, sha256,
             size_bytes, content_type, iso(utcnow())),
        )  # fmt: skip
        conn.execute("COMMIT")
    finally:
        conn.close()


def ingest(ctx: StageContext, services: StageServices) -> None:
    profile, _ = recording_profile(ctx)
    sources: dict[str, list[str]] = {}
    for original in _originals(ctx):
        ctx.check_cancelled()
        role = original.role
        match = _EXTENSION.search(original.key)
        if match is None:
            raise StageError(
                "invalid_input", f"{role} object has no file extension", retryable=False
            )
        parts = sources.setdefault(role, [])
        destination = safe_join(
            ctx.workspace, "originals", role, f"{len(parts) + 1:02d}.{match.group(1)}"
        )
        try:
            stored = services.store.download(
                original.key, destination, expected_sha256=original.sha256
            )
        except ChecksumMismatchError as error:
            raise StageError(
                "checksum_mismatch", f"{role} part {len(parts) + 1} is corrupted", retryable=True
            ) from error
        if original.sha256 is None:
            if stored.sha256 is None:
                raise StageError(
                    "checksum_missing", f"{role} part {len(parts) + 1} has no checksum",
                    retryable=True,
                )  # fmt: skip
            _register(ctx, original, stored.sha256, stored.size_bytes)
        parts.append(_relative(ctx, destination))
    missing = [role for role in REQUIRED_ROLES[profile] if role not in sources]
    if missing:
        raise StageError("invalid_input", f"missing inputs: {', '.join(missing)}", retryable=False)
    write_manifest(ctx.workspace, "ingest.json", {"profile": profile, "sources": sources})


def _concat(ctx: StageContext, role: str, parts: Sequence[Path]) -> Path:
    suffixes = {part.suffix for part in parts}
    if len(suffixes) != 1:
        raise StageError("invalid_input", f"{role} parts use different formats", retryable=False)
    listing = work_dir(ctx.workspace) / f"join-{role}.txt"
    # Paths are generated by ingest (`NN.ext`), so quoting is safe and simple.
    listing.write_text("".join(f"file '{part}'\n" for part in parts), encoding="utf-8")
    output = work_dir(ctx.workspace) / f"joined-{role}{parts[0].suffix}"
    ffmpeg(
        ctx,
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(listing),
        "-c",
        "copy",
        str(output),
        log_name=f"join-{role}",
    )
    return output


def join(ctx: StageContext, _services: StageServices) -> None:
    """Join split recordings back to back (recorders split long takes into parts).

    Limitation: parts are placed without gaps. Screen recordings paused in between are
    not placed on the timeline yet; the sync stage reports low confidence for them.
    """
    manifest = read_manifest(ctx.workspace, "ingest.json")
    joined: dict[str, str] = {}
    for role, parts in manifest["sources"].items():
        ctx.check_cancelled()
        paths = [_resolve(ctx, part) for part in parts]
        joined[role] = _relative(ctx, paths[0] if len(paths) == 1 else _concat(ctx, role, paths))
    write_manifest(ctx.workspace, "join.json", {"profile": manifest["profile"], "sources": joined})


def probe_stage(ctx: StageContext, _services: StageServices) -> None:
    manifest = read_manifest(ctx.workspace, "join.json")
    result: dict[str, Any] = {}
    for role, relative in manifest["sources"].items():
        path = _resolve(ctx, relative)
        try:
            data = probe(ctx, path, work_dir(ctx.workspace) / f"probe-{role}.json")
        except StageError as error:
            raise StageError(
                "invalid_input", f"{role} is not a readable media file", retryable=False
            ) from error
        video, audio = stream(data, "video"), stream(data, "audio")
        duration = duration_of(data)
        if role in VIDEO_ROLES and video is None:
            raise StageError("invalid_input", f"{role} has no video stream", retryable=False)
        if role in ("microphone", "video") and audio is None:
            raise StageError("invalid_input", f"{role} has no audio stream", retryable=False)
        if duration <= 0 or duration > ctx.settings.max_recording_seconds:
            raise StageError(
                "invalid_input",
                f"{role} duration {duration:.0f} s is out of range",
                retryable=False,
            )
        result[role] = {
            "path": relative,
            "duration": duration,
            "has_audio": audio is not None,
            "has_video": video is not None,
            "video_codec": video.get("codec_name") if video else None,
            "width": video.get("width") if video else None,
            "height": video.get("height") if video else None,
            "audio_codec": audio.get("codec_name") if audio else None,
            "sample_rate": int(audio["sample_rate"])
            if audio and audio.get("sample_rate")
            else None,
        }
    write_manifest(ctx.workspace, "probe.json", {"profile": manifest["profile"], "sources": result})


def proxy(ctx: StageContext, _services: StageServices) -> None:
    """720p, constant 30 fps, H.264 (CPU) proxies for analysis; no audio."""
    manifest = read_manifest(ctx.workspace, "probe.json")
    proxies: dict[str, str] = {}
    threads = str(ctx.settings.ffmpeg_threads)
    for role, info in manifest["sources"].items():
        if not info["has_video"]:
            continue
        ctx.check_cancelled()
        output = work_dir(ctx.workspace) / f"proxy-{role}.mp4"
        ffmpeg(
            ctx,
            "-i", str(_resolve(ctx, info["path"])),
            "-vf", f"scale=-2:{PROXY_HEIGHT},fps={PROXY_FPS}",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-g", str(PROXY_FPS),
            "-pix_fmt", "yuv420p", "-threads", threads, "-an", str(output),
            log_name=f"proxy-{role}",
        )  # fmt: skip
        proxies[role] = _relative(ctx, output)
    write_manifest(ctx.workspace, "proxy.json", {"proxies": proxies})
