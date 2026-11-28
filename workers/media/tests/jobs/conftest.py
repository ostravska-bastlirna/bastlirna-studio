"""Test database built from the real migrations in packages/db/migrations."""

from __future__ import annotations

import itertools
import sqlite3
from collections.abc import Iterator, Sequence
from pathlib import Path

import pytest

from studio_worker.contracts.state_machine import STAGE_NAMES
from studio_worker.jobs.db import connect

MIGRATIONS = Path(__file__).resolve().parents[4] / "packages" / "db" / "migrations"
_ids = itertools.count(1)


def new_id() -> str:
    return f"{next(_ids):026d}"


def apply_migrations(conn: sqlite3.Connection) -> None:
    files = sorted(MIGRATIONS.glob("*.sql"))
    for version, path in enumerate(files, start=1):
        conn.executescript(path.read_text(encoding="utf-8"))
        conn.execute(f"PRAGMA user_version = {version}")


@pytest.fixture
def db_path(tmp_path: Path) -> Path:
    path = tmp_path / "studio.sqlite"
    conn = connect(path)
    apply_migrations(conn)
    conn.close()
    return path


@pytest.fixture
def conn(db_path: Path) -> Iterator[sqlite3.Connection]:
    connection = connect(db_path)
    yield connection
    connection.close()


def add_recording(
    conn: sqlite3.Connection,
    stages: Sequence[str],
    *,
    status: str = "QUEUED",
    mode: str = "review",
    max_attempts: int = 2,
    created_at: str = "2026-11-28T10:00:00.000Z",
) -> tuple[str, dict[str, str]]:
    recording_id = new_id()
    conn.execute(
        "INSERT INTO recordings (id, status, profile, mode, input_json, created_by, created_at, "
        "updated_at) VALUES (?, ?, 'camera_mic', ?, '{}', 'test', ?, ?)",
        (recording_id, status, mode, created_at, created_at),
    )
    stage_ids: dict[str, str] = {}
    for name in stages:
        stage_id = new_id()
        stage_ids[name] = stage_id
        conn.execute(
            "INSERT INTO stages (id, recording_id, name, ordinal, status, max_attempts, "
            "pipeline_version) VALUES (?, ?, ?, ?, 'pending', ?, 'test')",
            (stage_id, recording_id, name, STAGE_NAMES.index(name), max_attempts),
        )
    return recording_id, stage_ids


def stage_status(conn: sqlite3.Connection, stage_id: str) -> str:
    return str(conn.execute("SELECT status FROM stages WHERE id = ?", (stage_id,)).fetchone()[0])


def recording_status(conn: sqlite3.Connection, recording_id: str) -> str:
    row = conn.execute("SELECT status FROM recordings WHERE id = ?", (recording_id,)).fetchone()
    return str(row[0])
