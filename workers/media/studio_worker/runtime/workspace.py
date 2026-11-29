"""Per-recording local workspace. Media tools need random access, so objects are copied
here from RustFS, processed, uploaded back and the directory is removed."""

from __future__ import annotations

import shutil
from pathlib import Path

from studio_worker.paths import safe_join


def recording_workspace(root: Path, recording_id: str) -> Path:
    path = safe_join(root, recording_id)
    path.mkdir(parents=True, exist_ok=True)
    return path


def directory_size(path: Path) -> int:
    """Apparent size of regular files below `path`; symlinks are not followed."""
    if not path.exists():
        return 0
    total = 0
    for item in path.rglob("*"):
        if item.is_file() and not item.is_symlink():
            total += item.stat().st_size
    return total


def remove_recording_workspace(root: Path, recording_id: str) -> None:
    """Delete only this recording's workspace; never anything outside the root."""
    path = safe_join(root, recording_id)
    if path.is_symlink():
        raise ValueError("workspace must not be a symlink")
    if path.exists():
        shutil.rmtree(path)
