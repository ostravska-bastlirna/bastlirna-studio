"""Edit decisions → kept ranges of the main audio, and main time → final video time.

All ranges are quantized to frame boundaries so video and audio are cut at identical
instants (the basis of lip sync after editing).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

from pydantic import ValidationError

from studio_worker.contracts.edit_decisions import EditDecisions
from studio_worker.runtime.stages import StageError

FPS = 30
MIN_SEGMENT = 1 / FPS


def quantize(seconds: float) -> float:
    return round(seconds * FPS) / FPS


@dataclass(frozen=True)
class Segment:
    main_start: float
    main_end: float
    video_start: float

    @property
    def duration(self) -> float:
        return self.main_end - self.main_start


def validate_decisions(data: dict[str, Any], main_duration: float) -> list[dict[str, Any]]:
    """Contract plus cross-field rules (end > start, within the recording, unique IDs)."""
    try:
        EditDecisions.model_validate(data)
    except ValidationError as error:
        raise StageError(
            "invalid_edit_decisions", f"{error.error_count()} contract errors", retryable=False
        ) from error
    decisions: list[dict[str, Any]] = data["decisions"]
    seen: set[str] = set()
    for decision in decisions:
        if decision["id"] in seen:
            raise StageError(
                "invalid_edit_decisions", f"duplicate {decision['id']}", retryable=False
            )
        seen.add(decision["id"])
        if not 0 <= decision["start"] < decision["end"] <= main_duration + 0.5:
            raise StageError(
                "invalid_edit_decisions",
                f"{decision['id']} is outside the recording",
                retryable=False,
            )
    return decisions


def _merge(ranges: Sequence[tuple[float, float]]) -> list[tuple[float, float]]:
    merged: list[tuple[float, float]] = []
    for start, end in sorted(ranges):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(merged[-1][1], end))
        else:
            merged.append((start, end))
    return merged


def keep_ranges(
    decisions: Sequence[dict[str, Any]], main_duration: float
) -> list[tuple[float, float]]:
    """Approved cuts are removed; a `keep` range cancels automatic cuts it touches."""
    approved = [d for d in decisions if d["status"] == "approved"]
    protected = [(d["start"], d["end"]) for d in approved if d["type"] == "keep"]

    def cancelled(decision: dict[str, Any]) -> bool:
        return decision["source"] == "auto" and any(
            decision["start"] < end and start < decision["end"] for start, end in protected
        )

    cuts = _merge(
        [
            (quantize(d["start"]), quantize(d["end"]))
            for d in approved
            if d["type"] != "keep" and not cancelled(d)
        ]
    )
    # Never past the real end: round the total down to a whole frame.
    total = math.floor(main_duration * FPS + 1e-6) / FPS
    kept: list[tuple[float, float]] = []
    cursor = 0.0
    for start, end in cuts:
        if start - cursor >= MIN_SEGMENT:
            kept.append((cursor, min(start, total)))
        cursor = max(cursor, end)
    if total - cursor >= MIN_SEGMENT:
        kept.append((cursor, total))
    if not kept:
        raise StageError("empty_edit", "the edit removes the whole recording", retryable=False)
    return kept


def build_segments(kept: Sequence[tuple[float, float]], intro_duration: float) -> list[Segment]:
    segments: list[Segment] = []
    position = intro_duration
    for start, end in kept:
        segments.append(Segment(main_start=start, main_end=end, video_start=position))
        position += end - start
    return segments


def to_video_time(main_time: float, segments: Sequence[Segment]) -> float | None:
    """Final-video time of a main-audio instant; a cut instant maps to the next kept frame."""
    for segment in segments:
        if main_time < segment.main_start:
            return segment.video_start
        if main_time <= segment.main_end:
            return segment.video_start + (main_time - segment.main_start)
    return None


def map_chapters(
    chapters: Sequence[dict[str, Any]], segments: Sequence[Segment]
) -> list[dict[str, Any]]:
    mapped: list[dict[str, Any]] = []
    for chapter in sorted(chapters, key=lambda item: float(item["start"])):
        video = to_video_time(float(chapter["start"]), segments)
        if video is None or (mapped and video <= mapped[-1]["video_start"]):
            continue
        mapped.append(
            {
                "title": str(chapter["title"])[:100],
                "main_start": chapter["start"],
                "video_start": round(video, 3),
            }
        )
    return mapped
