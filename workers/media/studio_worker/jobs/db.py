"""SQLite connection settings shared by the worker.

The schema is owned by packages/db (the web app applies migrations on start). The worker
only checks that the schema is at least the version it was built against.
"""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path

MIN_SCHEMA_VERSION = 2


class SchemaTooOldError(RuntimeError):
    """The database has not been migrated to the version this worker needs."""


def connect(path: Path | str, *, busy_timeout_ms: int = 5000) -> sqlite3.Connection:
    # isolation_level=None: transactions are explicit (BEGIN IMMEDIATE) so claims are atomic.
    conn = sqlite3.connect(path, isolation_level=None, timeout=busy_timeout_ms / 1000)
    conn.row_factory = sqlite3.Row
    conn.execute(f"PRAGMA busy_timeout = {int(busy_timeout_ms)}")
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    return conn


def require_schema(conn: sqlite3.Connection) -> int:
    version = int(conn.execute("PRAGMA user_version").fetchone()[0])
    if version < MIN_SCHEMA_VERSION:
        raise SchemaTooOldError(f"schema {version} < required {MIN_SCHEMA_VERSION}")
    return version


def iso(moment: datetime) -> str:
    """Canonical stored time: UTC, milliseconds, `Z` suffix (matches JS toISOString)."""
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def utcnow() -> datetime:
    return datetime.now(UTC)


def later(moment: datetime, seconds: float) -> str:
    return iso(moment + timedelta(seconds=seconds))
