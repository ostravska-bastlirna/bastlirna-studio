"""Retention keeps everything referenced and frees only what nothing needs (TASK-017)."""

from __future__ import annotations

import os
import sqlite3
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from studio_worker.jobs.db import iso
from studio_worker.jobs.retention import RetentionPolicy, run_retention
from tests.jobs.conftest import add_recording, new_id, recording_status

NOW = datetime(2026, 12, 20, 12, 0, tzinfo=UTC)
OLD = NOW - timedelta(days=30)
RECENT = NOW - timedelta(minutes=5)
BUCKET = "studio"


@dataclass
class FakeBucket:
    """In-memory stand-in for the S3 calls retention makes."""

    objects: dict[str, datetime] = field(default_factory=dict)
    multipart: dict[str, tuple[str, datetime]] = field(default_factory=dict)
    page_size: int = 2

    def put(self, key: str, modified: datetime = OLD) -> None:
        self.objects[key] = modified

    def list_objects_v2(self, **kwargs: Any) -> dict[str, Any]:
        keys = sorted(k for k in self.objects if k.startswith(kwargs["Prefix"]))
        start = int(kwargs.get("ContinuationToken") or 0)
        page = keys[start : start + self.page_size]
        more = start + self.page_size < len(keys)
        return {
            "Contents": [{"Key": k, "Size": 10, "LastModified": self.objects[k]} for k in page],
            "IsTruncated": more,
            "NextContinuationToken": str(start + self.page_size) if more else None,
        }

    def delete_objects(self, **kwargs: Any) -> dict[str, Any]:
        for item in kwargs["Delete"]["Objects"]:
            self.objects.pop(item["Key"], None)
        return {}

    def list_multipart_uploads(self, **kwargs: Any) -> dict[str, Any]:
        return {
            "Uploads": [
                {"Key": key, "UploadId": upload_id, "Initiated": initiated}
                for key, (upload_id, initiated) in self.multipart.items()
            ],
            "IsTruncated": False,
        }

    def abort_multipart_upload(self, **kwargs: Any) -> dict[str, Any]:
        self.multipart.pop(kwargs["Key"])
        return {}


def original(recording_id: str, name: str) -> str:
    return f"recordings/{recording_id}/originals/{name}"


def add_upload(
    conn: sqlite3.Connection,
    recording_id: str,
    key: str,
    status: str,
    *,
    part: int = 1,
    reason: str | None = None,
    updated: datetime = OLD,
) -> None:
    conn.execute(
        "INSERT INTO uploads (id, recording_id, role, part, object_key, file_name, extension, "
        "size_bytes, status, status_reason, created_by, created_at, updated_at) "
        "VALUES (?, ?, 'camera', ?, ?, 'talk.mp4', 'mp4', 10, ?, ?, 'test', ?, ?)",
        (new_id(), recording_id, part, key, status, reason, iso(updated), iso(updated)),
    )


def run(conn: sqlite3.Connection, bucket: FakeBucket, workspace: Path) -> Any:
    return run_retention(
        conn,
        client=bucket,
        bucket=BUCKET,
        workspace_root=workspace,
        policy=RetentionPolicy(),
        now=NOW,
    )


def test_keeps_originals_of_failed_jobs_and_artifacts(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    recording_id, _ = add_recording(conn, ["ingest"], status="FAILED")
    uploaded = original(recording_id, "camera-1-a.mp4")
    output = f"recordings/{recording_id}/outputs/lecture.mp4"
    add_upload(conn, recording_id, uploaded, "uploaded")
    conn.execute(
        "INSERT INTO artifacts (id, recording_id, kind, object_key, sha256, size_bytes, "
        "content_type, created_at) VALUES (?, ?, 'lecture_video', ?, ?, 10, 'video/mp4', ?)",
        (new_id(), recording_id, output, "0" * 64, iso(OLD)),
    )
    bucket = FakeBucket()
    bucket.put(uploaded)
    bucket.put(output)

    report = run(conn, bucket, tmp_path)

    assert set(bucket.objects) == {uploaded, output}
    assert report.deleted_objects == 0


def test_removes_removed_and_replaced_parts_with_tus_siblings(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    recording_id, _ = add_recording(conn, [], status="UPLOADING")
    removed = original(recording_id, "camera-1-a.mp4")
    replaced = original(recording_id, "camera-2-b.mp4")
    just_removed = original(recording_id, "camera-3-c.mp4")
    add_upload(conn, recording_id, removed, "removed")
    add_upload(conn, recording_id, replaced, "rejected", part=2, reason="replaced")
    add_upload(conn, recording_id, just_removed, "removed", part=3, updated=RECENT)
    bucket = FakeBucket()
    for key in (removed, replaced, just_removed):
        bucket.put(key)
        bucket.put(f"{key}.info")
    bucket.put(f"{removed}.part")
    bucket.multipart[replaced] = ("upload-1", OLD)

    report = run(conn, bucket, tmp_path)

    # The part removed five minutes ago is still within tusd's own grace period.
    assert set(bucket.objects) == {just_removed, f"{just_removed}.info"}
    assert bucket.multipart == {}
    assert report.deleted_objects == 5
    assert report.aborted_multipart == 1
    # Metadata stays.
    assert conn.execute("SELECT COUNT(*) FROM uploads").fetchone()[0] == 3


def test_removes_old_orphans_but_not_new_ones_or_other_areas(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    recording_id, _ = add_recording(conn, [], status="UPLOADING")
    old_orphan = original(recording_id, "screen-1-x.mp4")
    new_orphan = original(recording_id, "screen-2-y.mp4")
    intermediate = f"recordings/{recording_id}/intermediate/proxy.mp4"
    bucket = FakeBucket()
    bucket.put(old_orphan)
    bucket.put(f"{old_orphan}.info")
    bucket.put(new_orphan, RECENT)
    bucket.put(intermediate)

    run(conn, bucket, tmp_path)

    assert set(bucket.objects) == {new_orphan, intermediate}


def test_keeps_multipart_of_parts_still_uploading(conn: sqlite3.Connection, tmp_path: Path) -> None:
    recording_id, _ = add_recording(conn, [], status="UPLOADING")
    key = original(recording_id, "camera-1-a.mp4")
    add_upload(conn, recording_id, key, "uploading", updated=RECENT)
    bucket = FakeBucket()
    bucket.put(f"{key}.info")
    bucket.multipart[key] = ("upload-1", OLD)

    run(conn, bucket, tmp_path)

    assert key in bucket.multipart
    assert f"{key}.info" in bucket.objects


def test_abandons_stale_uploads_of_open_recordings_only(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    open_id, _ = add_recording(conn, [], status="UPLOADING")
    queued_id, _ = add_recording(conn, ["ingest"], status="QUEUED")
    stale = original(open_id, "camera-1-a.mp4")
    add_upload(conn, open_id, stale, "uploading")
    add_upload(conn, queued_id, original(queued_id, "camera-1-b.mp4"), "uploading")
    bucket = FakeBucket()
    bucket.put(f"{stale}.info")
    bucket.multipart[stale] = ("upload-1", OLD)

    report = run(conn, bucket, tmp_path)

    assert report.abandoned_uploads == 1
    rows = dict(conn.execute("SELECT recording_id, status FROM uploads").fetchall())
    assert rows == {open_id: "removed", queued_id: "uploading"}
    # Removed just now: its objects wait for the next pass after the grace period.
    assert f"{stale}.info" in bucket.objects


def test_workspaces_of_finished_unknown_and_old_failed_recordings(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    done_id, _ = add_recording(conn, [], status="COMPLETED")
    running_id, _ = add_recording(conn, ["ingest"], status="PROCESSING")
    old_failed, stages = add_recording(
        conn, ["ingest", "join"], status="FAILED", created_at=iso(OLD)
    )
    new_failed, _ = add_recording(conn, ["ingest"], status="FAILED", created_at=iso(RECENT))
    unknown = new_id()
    conn.execute("UPDATE stages SET status = 'succeeded' WHERE id = ?", (stages["ingest"],))
    conn.execute(
        "UPDATE stages SET status = 'failed', error_json = '{}' WHERE id = ?", (stages["join"],)
    )
    workspace = tmp_path / "workspace"
    for name in (done_id, running_id, old_failed, new_failed, unknown):
        (workspace / name / "work").mkdir(parents=True)
    old = (NOW - timedelta(days=2)).timestamp()
    os.utime(workspace / unknown, (old, old))

    report = run_retention(conn, client=None, bucket=None, workspace_root=workspace, now=NOW)

    assert sorted(path.name for path in workspace.iterdir()) == sorted([running_id, new_failed])
    assert report.removed_workspaces == 3
    assert report.reset_recordings == 1
    statuses = dict(
        conn.execute("SELECT name, status FROM stages WHERE recording_id = ?", (old_failed,))
    )
    # The failed stage stays failed for the organizer's retry; finished ones run again.
    assert statuses == {"ingest": "pending", "join": "failed"}
    assert recording_status(conn, old_failed) == "FAILED"


def test_storage_outage_does_not_stop_workspace_cleanup(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    done_id, _ = add_recording(conn, [], status="CANCELLED")
    (tmp_path / "workspace" / done_id).mkdir(parents=True)

    class Broken(FakeBucket):
        def list_objects_v2(self, **kwargs: Any) -> dict[str, Any]:
            raise ConnectionError("rustfs down")

    report = run(conn, Broken(), tmp_path / "workspace")

    assert report.errors == ["ConnectionError"]
    assert not (tmp_path / "workspace" / done_id).exists()


def test_explicit_deletion_cleans_all_areas_and_only_its_own_prefix(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    deleted = new_id()
    other, _ = add_recording(conn, [], status="COMPLETED")
    conn.execute(
        "INSERT INTO recording_deletions (recording_id, cleanup_after) VALUES (?, ?)",
        (deleted, iso(OLD)),
    )
    bucket = FakeBucket()
    for suffix in (
        "originals/video.mp4",
        "originals/video.mp4.info",
        "outputs/final.mp4",
        "intermediate/proxy.mp4",
        "previews/reel.mp4",
    ):
        bucket.put(f"recordings/{deleted}/{suffix}", RECENT)
    kept = f"recordings/{other}/outputs/final.mp4"
    bucket.put(kept)
    bucket.multipart[original(deleted, "video.mp4")] = ("upload", OLD)
    bucket.multipart[original(other, "video.mp4")] = ("other-upload", RECENT)
    (tmp_path / deleted).mkdir()

    report = run(conn, bucket, tmp_path)

    assert set(bucket.objects) == {kept}
    assert set(bucket.multipart) == {original(other, "video.mp4")}
    assert not (tmp_path / deleted).exists()
    assert report.deleted_objects == 5
    assert conn.execute("SELECT * FROM recording_deletions").fetchall() == []


def test_deletion_waits_for_grace_period_and_retries_partial_storage_failure(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    deleted = new_id()
    conn.execute(
        "INSERT INTO recording_deletions (recording_id, cleanup_after) VALUES (?, ?)",
        (deleted, iso(NOW + timedelta(hours=1))),
    )

    class PartialFailure(FakeBucket):
        def delete_objects(self, **kwargs: Any) -> dict[str, Any]:
            return {"Errors": [{"Key": item["Key"]} for item in kwargs["Delete"]["Objects"]]}

    bucket = PartialFailure()
    key = f"recordings/{deleted}/outputs/final.mp4"
    bucket.put(key, RECENT)
    (tmp_path / deleted).mkdir()
    run(conn, bucket, tmp_path)
    assert (tmp_path / deleted).exists()
    assert key in bucket.objects

    conn.execute("UPDATE recording_deletions SET cleanup_after = ?", (iso(OLD),))
    run(conn, bucket, tmp_path)
    assert key in bucket.objects
    assert conn.execute("SELECT COUNT(*) FROM recording_deletions").fetchone()[0] == 1

    healthy = FakeBucket(objects=bucket.objects)
    run(conn, healthy, tmp_path)
    assert healthy.objects == {}
    assert conn.execute("SELECT * FROM recording_deletions").fetchall() == []


def test_ordinary_orphan_cleanup_respects_pending_deletion_grace(
    conn: sqlite3.Connection, tmp_path: Path
) -> None:
    deleted = new_id()
    conn.execute(
        "INSERT INTO recording_deletions (recording_id, cleanup_after) VALUES (?, ?)",
        (deleted, iso(NOW + timedelta(hours=1))),
    )
    bucket = FakeBucket()
    key = original(deleted, "old-video.mp4")
    bucket.put(key, OLD)
    bucket.multipart[key] = ("still-finishing", OLD)
    run(conn, bucket, tmp_path)
    assert key in bucket.objects
    assert key in bucket.multipart
