"""Upload a workspace file to object storage and register it in `artifacts`.

Idempotent: a second publish of the same key replaces the row (object keys are unique),
so retries and re-runs after invalidation never create duplicates.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from studio_worker.ids import new_ulid
from studio_worker.jobs.db import connect, iso, utcnow
from studio_worker.pipeline.services import StageServices
from studio_worker.runtime.stages import StageContext, StageError
from studio_worker.storage.keys import InvalidObjectKeyError, StorageArea, object_key
from studio_worker.storage.objects import ChecksumMismatchError

CONTENT_TYPES = {
    ".mp4": "video/mp4",
    ".srt": "application/x-subrip",
    ".vtt": "text/vtt",
    ".txt": "text/plain",
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
}

_UPSERT = """
INSERT INTO artifacts (id, recording_id, stage_id, kind, object_key, sha256, size_bytes,
                       content_type, available, created_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
ON CONFLICT (object_key) DO UPDATE SET
  stage_id = excluded.stage_id, kind = excluded.kind, sha256 = excluded.sha256,
  size_bytes = excluded.size_bytes, content_type = excluded.content_type,
  available = 1, created_at = excluded.created_at
"""


@dataclass(frozen=True)
class Published:
    key: str
    kind: str
    sha256: str
    size_bytes: int


def publish(
    ctx: StageContext,
    services: StageServices,
    path: Path,
    *,
    kind: str,
    area: StorageArea,
    segments: tuple[str, ...],
) -> Published:
    try:
        key = object_key(ctx.claim.recording_id, area, *segments)
    except InvalidObjectKeyError as error:
        raise StageError("invalid_output_name", str(error), retryable=False) from error
    content_type = CONTENT_TYPES.get(path.suffix.lower(), "application/octet-stream")
    try:
        stored = services.store.upload(key, path, content_type=content_type)
    except ChecksumMismatchError as error:
        raise StageError(
            "upload_failed", f"{kind} upload did not verify", retryable=True
        ) from error
    except OSError as error:
        raise StageError(
            "upload_failed", f"{kind} upload failed: {type(error).__name__}", retryable=True
        ) from error
    if stored.sha256 is None:
        raise StageError("upload_failed", f"{kind} has no checksum after upload", retryable=True)
    conn = connect(ctx.settings.database_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            _UPSERT,
            (new_ulid(), ctx.claim.recording_id, ctx.claim.stage_id, kind, key, stored.sha256,
             stored.size_bytes, content_type, iso(utcnow())),
        )  # fmt: skip
        conn.execute("COMMIT")
    finally:
        conn.close()
    return Published(key=key, kind=kind, sha256=stored.sha256, size_bytes=stored.size_bytes)
