"""Well-known paths and atomic JSON manifests inside a recording workspace."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from studio_worker.runtime.stages import StageError


def work_dir(workspace: Path) -> Path:
    path = workspace / "work"
    path.mkdir(parents=True, exist_ok=True)
    return path


def write_json(path: Path, data: Any) -> None:
    partial = path.with_name(path.name + ".part")
    partial.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    partial.replace(path)


def read_manifest(workspace: Path, name: str) -> dict[str, Any]:
    """Read a previous stage's manifest; missing means that stage's work is gone."""
    path = work_dir(workspace) / name
    if not path.exists():
        raise StageError(
            "missing_stage_output",
            f"{name} is missing; the producing stage must run again",
            retryable=False,
        )
    data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return data


def write_manifest(workspace: Path, name: str, data: dict[str, Any]) -> Path:
    path = work_dir(workspace) / name
    write_json(path, data)
    return path
