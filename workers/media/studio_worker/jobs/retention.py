"""Retention: frees storage that nothing references any more (TASK-017).

What it removes:
- objects of upload parts that were removed or replaced (`uploads.status = 'removed'`, or
  rejected as `replaced`), with tusd's `.info` and `.part` siblings and open multipart uploads,
- objects and multipart uploads under `originals/` that no upload row knows (orphans),
- upload parts abandoned while still `uploading` for a long time (marked `removed` first),
- local workspaces of finished, cancelled or unknown recordings, and of failed recordings that
  waited longer than `failed_workspace_days` (their stages restart from the beginning).

What it never touches: originals of uploaded parts (also of failed or incomplete jobs),
anything referenced by an artifact or objects outside `originals/`, except for explicit
recording deletions: those remove the entire recording prefix after its grace period.
"""

from __future__ import annotations

import logging
import re
import sqlite3
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Protocol

from studio_worker.contracts.storage_keys import ULID_PATTERN
from studio_worker.jobs.db import iso, utcnow
from studio_worker.jobs.queue import _event, _immediate
from studio_worker.runtime.workspace import remove_recording_workspace

log = logging.getLogger("studio_worker.retention")

_ORIGINAL = re.compile(rf"^recordings/(?P<recording>{ULID_PATTERN})/originals/.+$")
_TUS_SUFFIXES = (".info", ".part")
_WORKSPACE_NAME = re.compile(rf"^{ULID_PATTERN}$")
_DELETE_BATCH = 1000


class BucketClient(Protocol):
    """The part of the boto3 S3 client retention uses (a fake in tests)."""

    def list_objects_v2(self, **kwargs: Any) -> Any: ...

    def delete_objects(self, **kwargs: Any) -> Any: ...

    def list_multipart_uploads(self, **kwargs: Any) -> Any: ...

    def abort_multipart_upload(self, **kwargs: Any) -> Any: ...


@dataclass(frozen=True)
class RetentionPolicy:
    # Removed parts: tusd terminates them itself; this is the safety net afterwards.
    removed_grace_seconds: float = 3600
    # Objects and multipart uploads no row knows: long enough for a pre-create in flight.
    orphan_grace_seconds: float = 24 * 3600
    abandoned_upload_days: float = 14
    failed_workspace_days: float = 14


@dataclass
class RetentionReport:
    abandoned_uploads: int = 0
    deleted_objects: int = 0
    deleted_bytes: int = 0
    aborted_multipart: int = 0
    removed_workspaces: int = 0
    reset_recordings: int = 0
    errors: list[str] = field(default_factory=list)


def _base_key(key: str) -> str:
    for suffix in _TUS_SUFFIXES:
        if key.endswith(suffix):
            return key[: -len(suffix)]
    return key


def _parse(stamp: str) -> datetime:
    return datetime.fromisoformat(stamp.replace("Z", "+00:00"))


@dataclass(frozen=True)
class _References:
    keep: frozenset[str]
    # Removed or replaced part key -> when it was removed.
    removed: dict[str, datetime]
    uploading: frozenset[str]
    deleting: frozenset[str]


def _references(conn: sqlite3.Connection) -> _References:
    keep: set[str] = set()
    removed: dict[str, datetime] = {}
    uploading: set[str] = set()
    for row in conn.execute("SELECT object_key, status, status_reason, updated_at FROM uploads"):
        key = str(row["object_key"])
        if row["status"] == "removed" or (
            row["status"] == "rejected" and row["status_reason"] == "replaced"
        ):
            removed[key] = _parse(str(row["updated_at"]))
        else:
            keep.add(key)
            if row["status"] == "uploading":
                uploading.add(key)
    keep.update(str(row[0]) for row in conn.execute("SELECT object_key FROM artifacts"))
    # A key that is both removed and kept (re-registered) stays.
    for key in keep:
        removed.pop(key, None)
    deleting = frozenset(
        str(row[0]) for row in conn.execute("SELECT recording_id FROM recording_deletions")
    )
    return _References(frozenset(keep), removed, frozenset(uploading), deleting)


def abandon_stale_uploads(conn: sqlite3.Connection, policy: RetentionPolicy, now: datetime) -> int:
    """Marks parts stuck in `uploading` as removed, only while their recording takes uploads."""
    cutoff = iso(now - timedelta(days=policy.abandoned_upload_days))
    with _immediate(conn):
        rows = conn.execute(
            "SELECT u.id, u.recording_id, u.role, u.part FROM uploads u "
            "JOIN recordings r ON r.id = u.recording_id "
            "WHERE u.status = 'uploading' AND u.updated_at < ? "
            "AND r.status IN ('DRAFT', 'UPLOADING')",
            (cutoff,),
        ).fetchall()
        for row in rows:
            conn.execute(
                "UPDATE uploads SET status = 'removed', status_reason = 'abandoned', "
                "updated_at = ? WHERE id = ?",
                (iso(now), row["id"]),
            )
            _event(
                conn,
                str(row["recording_id"]),
                None,
                "info",
                f"retention: {row['role']} part {row['part']} abandoned while uploading; "
                "it has to be uploaded again",
                now,
            )
    return len(rows)


def _list_originals(
    client: BucketClient, bucket: str, prefix: str = "recordings/", *, all_areas: bool = False
) -> Iterator[dict[str, Any]]:
    token: str | None = None
    while True:
        kwargs: dict[str, Any] = {"Bucket": bucket, "Prefix": prefix}
        if token:
            kwargs["ContinuationToken"] = token
        page = client.list_objects_v2(**kwargs)
        for item in page.get("Contents", []) or []:
            if str(item["Key"]).startswith(prefix) and (
                all_areas or _ORIGINAL.match(str(item["Key"]))
            ):
                yield item
        if not page.get("IsTruncated"):
            return
        token = page.get("NextContinuationToken")


def _list_multipart(
    client: BucketClient, bucket: str, prefix: str = "recordings/", *, all_areas: bool = False
) -> Iterator[dict[str, Any]]:
    key_marker: str | None = None
    upload_marker: str | None = None
    while True:
        kwargs: dict[str, Any] = {"Bucket": bucket, "Prefix": prefix}
        if key_marker:
            kwargs["KeyMarker"] = key_marker
        if upload_marker:
            kwargs["UploadIdMarker"] = upload_marker
        page = client.list_multipart_uploads(**kwargs)
        for item in page.get("Uploads", []) or []:
            if str(item["Key"]).startswith(prefix) and (
                all_areas or _ORIGINAL.match(str(item["Key"]))
            ):
                yield item
        if not page.get("IsTruncated"):
            return
        key_marker = page.get("NextKeyMarker")
        upload_marker = page.get("NextUploadIdMarker")


def _expired(
    key: str, modified: datetime, refs: _References, policy: RetentionPolicy, now: datetime
) -> bool:
    # Explicit deletion owns these prefixes, including the wait for in-flight work.
    if key.split("/", 2)[1] in refs.deleting:
        return False
    base = _base_key(key)
    if base in refs.keep:
        return False
    removed_at = refs.removed.get(base)
    if removed_at is not None:
        return now - removed_at >= timedelta(seconds=policy.removed_grace_seconds)
    return now - modified >= timedelta(seconds=policy.orphan_grace_seconds)


def clean_objects(
    conn: sqlite3.Connection,
    client: BucketClient,
    bucket: str,
    policy: RetentionPolicy,
    now: datetime,
    report: RetentionReport,
) -> None:
    refs = _references(conn)
    doomed: list[tuple[str, int]] = [
        (str(item["Key"]), int(item.get("Size", 0)))
        for item in _list_originals(client, bucket)
        if _expired(str(item["Key"]), item["LastModified"], refs, policy, now)
    ]
    for start in range(0, len(doomed), _DELETE_BATCH):
        batch = doomed[start : start + _DELETE_BATCH]
        response = client.delete_objects(
            Bucket=bucket,
            Delete={"Objects": [{"Key": key} for key, _ in batch], "Quiet": True},
        )
        failed = {str(error.get("Key")) for error in response.get("Errors", []) or []}
        for key, size in batch:
            if key in failed:
                report.errors.append("delete_failed")
                continue
            report.deleted_objects += 1
            report.deleted_bytes += size

    for upload in _list_multipart(client, bucket):
        key = str(upload["Key"])
        # A part still uploading needs its multipart upload to resume.
        if key in refs.uploading or not _expired(key, upload["Initiated"], refs, policy, now):
            continue
        client.abort_multipart_upload(Bucket=bucket, Key=key, UploadId=upload["UploadId"])
        report.aborted_multipart += 1


def _reset_failed(conn: sqlite3.Connection, recording_id: str, now: datetime) -> bool:
    """Puts every finished stage of a failed recording back to pending; False if it moved on."""
    with _immediate(conn):
        row = conn.execute("SELECT status FROM recordings WHERE id = ?", (recording_id,)).fetchone()
        running = conn.execute(
            "SELECT 1 FROM stages WHERE recording_id = ? AND status = 'running'", (recording_id,)
        ).fetchone()
        if row is None or row["status"] != "FAILED" or running is not None:
            return False
        conn.execute(
            "UPDATE stages SET status = 'pending', error_json = NULL, progress_json = NULL, "
            "started_at = NULL, finished_at = NULL, "
            "max_attempts = max(max_attempts, attempt + 1) "
            "WHERE recording_id = ? AND status IN ('succeeded', 'invalidated')",
            (recording_id,),
        )
        _event(
            conn,
            recording_id,
            None,
            "info",
            "retention: workspace of the failed recording removed; "
            "a retry starts again from the first stage",
            now,
        )
    return True


def clean_workspaces(
    conn: sqlite3.Connection,
    workspace_root: Path,
    policy: RetentionPolicy,
    now: datetime,
    report: RetentionReport,
) -> None:
    if not workspace_root.is_dir():
        return
    failed_cutoff = now - timedelta(days=policy.failed_workspace_days)
    orphan_cutoff = now - timedelta(seconds=policy.orphan_grace_seconds)
    for path in sorted(workspace_root.iterdir()):
        if not path.is_dir() or path.is_symlink() or not _WORKSPACE_NAME.match(path.name):
            continue
        recording_id = path.name
        row = conn.execute(
            "SELECT status, updated_at FROM recordings WHERE id = ?", (recording_id,)
        ).fetchone()
        running = conn.execute(
            "SELECT 1 FROM stages WHERE recording_id = ? AND status = 'running'", (recording_id,)
        ).fetchone()
        if running is not None:
            continue
        if row is None:
            if conn.execute(
                "SELECT 1 FROM recording_deletions WHERE recording_id = ?", (recording_id,)
            ).fetchone():
                continue
            modified = datetime.fromtimestamp(path.stat().st_mtime, tz=now.tzinfo)
            if modified > orphan_cutoff:
                continue
        elif row["status"] == "FAILED":
            if _parse(str(row["updated_at"])) > failed_cutoff:
                continue
            if not _reset_failed(conn, recording_id, now):
                continue
            report.reset_recordings += 1
        elif row["status"] not in ("COMPLETED", "CANCELLED"):
            continue
        remove_recording_workspace(workspace_root, recording_id)
        report.removed_workspaces += 1


def clean_deleted_recordings(
    conn: sqlite3.Connection,
    client: BucketClient,
    bucket: str,
    workspace_root: Path,
    now: datetime,
    report: RetentionReport,
) -> None:
    """Retry durable cleanup requests; never forget one after a partial storage failure."""
    rows = conn.execute(
        "SELECT recording_id FROM recording_deletions WHERE cleanup_after <= ?", (iso(now),)
    ).fetchall()
    for row in rows:
        recording_id = str(row["recording_id"])
        if not _WORKSPACE_NAME.fullmatch(recording_id):
            report.errors.append("invalid_recording_id")
            continue
        # IDs cannot be reused, but protect an existing recording even with a corrupt request.
        if conn.execute("SELECT 1 FROM recordings WHERE id = ?", (recording_id,)).fetchone():
            report.errors.append("recording_still_exists")
            continue
        prefix = f"recordings/{recording_id}/"
        try:
            # Snapshot before mutating paginated listings so no page can be skipped.
            uploads = list(_list_multipart(client, bucket, prefix, all_areas=True))
            for upload in uploads:
                client.abort_multipart_upload(
                    Bucket=bucket, Key=upload["Key"], UploadId=upload["UploadId"]
                )
                report.aborted_multipart += 1
            objects = list(_list_originals(client, bucket, prefix, all_areas=True))
            failed = False
            for start in range(0, len(objects), _DELETE_BATCH):
                batch = objects[start : start + _DELETE_BATCH]
                response = client.delete_objects(
                    Bucket=bucket,
                    Delete={"Objects": [{"Key": item["Key"]} for item in batch], "Quiet": True},
                )
                errors = {str(error.get("Key")) for error in response.get("Errors", []) or []}
                if errors:
                    failed = True
                    report.errors.append("delete_failed")
                for item in batch:
                    if item["Key"] not in errors:
                        report.deleted_objects += 1
                        report.deleted_bytes += int(item.get("Size", 0))
            if failed:
                continue
            remove_recording_workspace(workspace_root, recording_id)
            with _immediate(conn):
                conn.execute(
                    "DELETE FROM recording_deletions WHERE recording_id = ?", (recording_id,)
                )
        except Exception as error:
            report.errors.append(type(error).__name__)
            log.warning(
                "recording deletion cleanup failed",
                extra={"recording_id": recording_id, "code": type(error).__name__},
            )


def run_retention(
    conn: sqlite3.Connection,
    *,
    client: BucketClient | None,
    bucket: str | None,
    workspace_root: Path,
    policy: RetentionPolicy | None = None,
    now: datetime | None = None,
) -> RetentionReport:
    """One retention pass. Each part is independent: a storage error leaves the rest running."""
    policy = policy or RetentionPolicy()
    now = now or utcnow()
    report = RetentionReport()
    report.abandoned_uploads = abandon_stale_uploads(conn, policy, now)
    if client is not None and bucket:
        clean_deleted_recordings(conn, client, bucket, workspace_root, now, report)
        try:
            clean_objects(conn, client, bucket, policy, now, report)
        # Storage outages must not stop the worker; the next pass tries again.
        except Exception as error:
            report.errors.append(type(error).__name__)
            log.warning("retention could not clean storage", extra={"code": type(error).__name__})
    clean_workspaces(conn, workspace_root, policy, now, report)
    log.info(
        "retention pass finished",
        extra={
            "abandoned_uploads": report.abandoned_uploads,
            "deleted_objects": report.deleted_objects,
            "deleted_bytes": report.deleted_bytes,
            "aborted_multipart": report.aborted_multipart,
            "removed_workspaces": report.removed_workspaces,
            "reset_recordings": report.reset_recordings,
            "errors": len(report.errors),
        },
    )
    return report
