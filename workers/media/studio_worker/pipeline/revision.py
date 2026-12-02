"""Restore durable editorial artifacts when rebuilding a completed reel's workspace."""

from __future__ import annotations

from studio_worker.jobs.db import connect
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.workdir import work_dir
from studio_worker.runtime.stages import StageContext, StageError
from studio_worker.storage.keys import object_key


def revision(ctx: StageContext) -> bool | None:
    conn = connect(ctx.settings.database_path)
    try:
        row = conn.execute(
            "SELECT reuse_editorial FROM reel_revisions WHERE recording_id = ?",
            (ctx.claim.recording_id,),
        ).fetchone()
        return bool(row["reuse_editorial"]) if row else None
    finally:
        conn.close()


def restore(
    ctx: StageContext,
    services: StageServices,
    folder: str,
    name: str,
    *,
    target: str | None = None,
    required: bool = True,
) -> bool:
    key = object_key(ctx.claim.recording_id, "outputs", folder, name)
    conn = connect(ctx.settings.database_path)
    try:
        row = conn.execute(
            "SELECT sha256 FROM artifacts WHERE recording_id = ? "
            "AND object_key = ? AND available = 1",
            (ctx.claim.recording_id, key),
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        if not required:
            return False
        raise StageError("revision_source_missing", f"saved {name} is unavailable", retryable=False)
    try:
        services.store.download(
            key, work_dir(ctx.workspace) / (target or name), expected_sha256=row["sha256"]
        )
    except OSError as error:
        raise StageError(
            "revision_restore_failed", f"cannot restore {name}", retryable=True
        ) from error
    return True
