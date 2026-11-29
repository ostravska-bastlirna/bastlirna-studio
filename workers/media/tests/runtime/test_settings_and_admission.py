from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest

from studio_worker.runtime.admission import Probes, check_admission
from studio_worker.runtime.settings import SettingsError, WorkerSettings

GIB = 1024**3


def _settings(tmp_path: Path) -> WorkerSettings:
    return WorkerSettings.from_env(
        {"DATABASE_PATH": str(tmp_path / "db.sqlite"), "WORKSPACE_DIR": str(tmp_path / "ws")}
    )


def _probes(**overrides: object) -> Probes:
    values: dict[str, object] = {
        "free_disk": lambda _path: 500 * GIB,
        "workspace_size": lambda _path: 0,
        "available_memory": lambda: 8 * GIB,
        "load_per_cpu": lambda: 0.2,
    }
    values.update(overrides)
    return Probes(**values)  # type: ignore[arg-type]


def test_defaults_are_conservative(tmp_path: Path) -> None:
    settings = _settings(tmp_path)

    assert settings.max_concurrency == 1
    assert settings.ffmpeg_threads == 2
    assert settings.poll_seconds >= 5
    assert settings.heartbeat_seconds * 2 <= settings.lease_seconds


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("WORKER_MAX_CONCURRENCY", "5"),
        ("WORKER_MAX_CONCURRENCY", "1.5"),
        ("WORKER_POLL_SECONDS", "1"),
        ("FFMPEG_THREADS", "64"),
        ("MIN_FREE_DISK_GB", "abc"),
        ("WORKER_HEARTBEAT_SECONDS", "100"),
    ],
)
def test_out_of_range_settings_are_rejected(tmp_path: Path, name: str, value: str) -> None:
    env = {"DATABASE_PATH": "db", "WORKSPACE_DIR": "ws", name: value}

    with pytest.raises(SettingsError):
        WorkerSettings.from_env(env)


def test_required_paths(tmp_path: Path) -> None:
    with pytest.raises(SettingsError, match="DATABASE_PATH"):
        WorkerSettings.from_env({"WORKSPACE_DIR": "ws"})


def test_admission_allows_when_every_probe_has_headroom(tmp_path: Path) -> None:
    assert check_admission(_settings(tmp_path), _probes()).allowed


@pytest.mark.parametrize(
    ("override", "reason"),
    [
        ({"free_disk": lambda _p: 5 * GIB}, "free disk"),
        ({"workspace_size": lambda _p: 200 * GIB}, "workspace"),
        ({"available_memory": lambda: 256 * 1024**2}, "available memory"),
        ({"load_per_cpu": lambda: 3.0}, "load"),
    ],
)
def test_admission_blocks_on_each_threshold(
    tmp_path: Path, override: dict[str, object], reason: str
) -> None:
    admission = check_admission(_settings(tmp_path), _probes(**override))

    assert not admission.allowed
    assert any(reason in item for item in admission.reasons)


def test_unknown_memory_and_load_do_not_block(tmp_path: Path) -> None:
    probes = _probes(available_memory=lambda: None, load_per_cpu=lambda: None)

    assert check_admission(replace(_settings(tmp_path)), probes).allowed
