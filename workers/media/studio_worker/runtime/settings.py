"""Worker settings from the environment.

These are the server-side ceilings (PLAN.md R11). Application settings stored in the
database may only lower them, never raise them.
"""

from __future__ import annotations

import os
import socket
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path


class SettingsError(ValueError):
    """Missing or out-of-range worker settings."""


def _number(source: Mapping[str, str], name: str, default: float, low: float, high: float) -> float:
    raw = source.get(name)
    if raw is None or raw == "":
        return default
    try:
        value = float(raw)
    except ValueError as error:
        raise SettingsError(f"{name} must be a number") from error
    if not low <= value <= high:
        raise SettingsError(f"{name} must be between {low:g} and {high:g}")
    return value


def _int(source: Mapping[str, str], name: str, default: int, low: int, high: int) -> int:
    value = _number(source, name, default, low, high)
    if value != int(value):
        raise SettingsError(f"{name} must be a whole number")
    return int(value)


@dataclass(frozen=True)
class WorkerSettings:
    worker_id: str
    database_path: Path
    workspace_dir: Path
    max_concurrency: int = 1
    lease_seconds: float = 120
    heartbeat_seconds: float = 30
    poll_seconds: float = 15
    default_stage_timeout_seconds: float = 4 * 3600
    shutdown_grace_seconds: float = 20
    ffmpeg_threads: int = 2
    whisper_threads: int = 2
    min_free_disk_bytes: int = 20 * 1024**3
    workspace_max_bytes: int = 100 * 1024**3
    min_available_memory_bytes: int = 1024**3
    max_load_per_cpu: float = 1.5
    max_recording_seconds: float = 5 * 3600
    reel_min_seconds: float = 30
    reel_max_seconds: float = 60
    log_tail_bytes: int = 16 * 1024
    log_file_max_bytes: int = 32 * 1024**2
    # Retention (jobs/retention.py): how often an idle worker runs a pass, and its limits.
    retention_interval_seconds: float = 3600
    retention_abandoned_upload_days: float = 14
    retention_failed_workspace_days: float = 14

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> WorkerSettings:
        source = os.environ if env is None else env
        for name in ("DATABASE_PATH", "WORKSPACE_DIR"):
            if not source.get(name):
                raise SettingsError(f"{name} is required")
        lease = _number(source, "WORKER_LEASE_SECONDS", 120, 10, 3600)
        heartbeat = _number(source, "WORKER_HEARTBEAT_SECONDS", 30, 1, 600)
        if heartbeat * 2 > lease:
            raise SettingsError("WORKER_HEARTBEAT_SECONDS must be at most half the lease")
        gib = 1024**3
        return cls(
            worker_id=source.get("WORKER_ID") or f"{socket.gethostname()}-{os.getpid()}",
            database_path=Path(source["DATABASE_PATH"]),
            workspace_dir=Path(source["WORKSPACE_DIR"]),
            # One media job at a time by default; more only when explicitly configured.
            max_concurrency=_int(source, "WORKER_MAX_CONCURRENCY", 1, 1, 4),
            lease_seconds=lease,
            heartbeat_seconds=heartbeat,
            # Avoid rapid polling of SQLite and host metrics.
            poll_seconds=_number(source, "WORKER_POLL_SECONDS", 15, 5, 600),
            default_stage_timeout_seconds=_number(
                source, "WORKER_STAGE_TIMEOUT_SECONDS", 4 * 3600, 60, 24 * 3600
            ),
            shutdown_grace_seconds=_number(source, "WORKER_SHUTDOWN_GRACE_SECONDS", 20, 1, 300),
            ffmpeg_threads=_int(source, "FFMPEG_THREADS", 2, 1, 16),
            whisper_threads=_int(source, "WHISPER_THREADS", 2, 1, 16),
            min_free_disk_bytes=int(_number(source, "MIN_FREE_DISK_GB", 20, 1, 10_000) * gib),
            workspace_max_bytes=int(_number(source, "WORKSPACE_MAX_GB", 100, 1, 10_000) * gib),
            min_available_memory_bytes=int(
                _number(source, "MIN_AVAILABLE_MEMORY_MB", 1024, 128, 1024 * 1024) * 1024**2
            ),
            max_load_per_cpu=_number(source, "MAX_LOAD_PER_CPU", 1.5, 0.1, 16),
            max_recording_seconds=_number(source, "MAX_RECORDING_SECONDS", 5 * 3600, 60, 12 * 3600),
            reel_min_seconds=_number(source, "REEL_MIN_SECONDS", 30, 3, 180),
            reel_max_seconds=_number(source, "REEL_MAX_SECONDS", 60, 3, 180),
            retention_interval_seconds=_number(
                source, "RETENTION_INTERVAL_SECONDS", 3600, 60, 7 * 24 * 3600
            ),
            retention_abandoned_upload_days=_number(
                source, "RETENTION_ABANDONED_UPLOAD_DAYS", 14, 1, 365
            ),
            retention_failed_workspace_days=_number(
                source, "RETENTION_FAILED_WORKSPACE_DAYS", 14, 1, 365
            ),
        )
