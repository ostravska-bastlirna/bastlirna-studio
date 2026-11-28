"""Path containment helpers for the worker workspace.

Every file the worker touches lives under a per-recording workspace root.
Names that come from uploads or the database are never trusted to stay inside it.
"""

from __future__ import annotations

import re
from pathlib import Path

_SAFE_SEGMENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


class UnsafePathError(ValueError):
    """Raised when a path would escape its root or contains an unsafe segment."""


def safe_join(root: Path, *segments: str) -> Path:
    """Join validated segments onto ``root`` and guarantee the result stays inside it.

    Segments must be plain names (letters, digits, ``.``, ``_``, ``-``); separators,
    ``..``, absolute paths and hidden names are rejected. Symlinks are resolved before
    the containment check, so a link pointing outside the root is rejected too.
    """
    if not segments:
        raise UnsafePathError("at least one segment is required")
    for segment in segments:
        if not _SAFE_SEGMENT.fullmatch(segment) or segment in {".", ".."}:
            raise UnsafePathError(f"unsafe path segment: {segment!r}")
    resolved_root = root.resolve()
    candidate = resolved_root.joinpath(*segments).resolve()
    if not candidate.is_relative_to(resolved_root):
        raise UnsafePathError("path escapes the workspace root")
    return candidate
