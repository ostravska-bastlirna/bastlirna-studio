"""Health check and model provisioning entry points."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from studio_worker import health, models
from studio_worker.jobs.db import MIN_SCHEMA_VERSION


def test_health_needs_the_migrated_database(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = tmp_path / "studio.sqlite"
    monkeypatch.setenv("DATABASE_PATH", str(db))
    sqlite3.connect(db).execute(f"PRAGMA user_version = {MIN_SCHEMA_VERSION - 1}")
    assert health.main() == 1
    conn = sqlite3.connect(db)
    conn.execute(f"PRAGMA user_version = {MIN_SCHEMA_VERSION}")
    conn.close()
    assert health.main() == 0
    monkeypatch.delenv("DATABASE_PATH")
    assert health.main() == 1


def test_models_downloads_into_the_given_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, str]] = []

    def fake(name: str, cache_dir: str) -> str:
        calls.append((name, cache_dir))
        return cache_dir

    monkeypatch.setattr("faster_whisper.utils.download_model", fake)
    assert models.main(["--dir", str(tmp_path / "m"), "--model", "tiny"]) == 0
    assert calls == [("tiny", str(tmp_path / "m"))]
