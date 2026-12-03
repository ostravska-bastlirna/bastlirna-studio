"""Shared spoken-duration limits for AI selection and highlight validation."""

from __future__ import annotations

from typing import Any

from studio_worker.runtime.settings import WorkerSettings


def reel_limits(recording: dict[str, Any], settings: WorkerSettings) -> tuple[float, float]:
    duration = (recording.get("reelSettings") or {}).get("durationSeconds")
    if duration is None:
        return settings.reel_min_seconds, settings.reel_max_seconds
    # Keep whole sentences; the end card is added separately by the renderer.
    target = float(duration)
    return max(3.0, target - 5.0), target
