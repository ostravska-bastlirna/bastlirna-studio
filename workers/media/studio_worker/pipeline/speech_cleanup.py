"""Conservative, timestamp-based removal of dead air and explicit vocal hesitations.

Never infer missing speech from an empty transcript. Keep ordinary lexical words,
low-confidence tokens and short conversational pauses. Human protected ranges win.
"""

from __future__ import annotations

import math
import re
from collections.abc import Sequence
from typing import Any

from studio_worker.pipeline.timeline import FPS
from studio_worker.pipeline.word_timing import transcript_words
from studio_worker.runtime.stages import StageError

PAUSE_MIN = 0.65
PAUSE_KEEP = 0.12
EDGE_MIN = 0.3
_FILLER = re.compile(r"(?:e+h+m+|u+h+m*|u+m+|h+m+|a+h+|á+h*|e{2,}|a{2,}|á{2,})")


def _merge(ranges: Sequence[tuple[float, float]]) -> list[tuple[float, float]]:
    merged: list[tuple[float, float]] = []
    for start, end in sorted(ranges):
        if merged and start <= merged[-1][1]:
            merged[-1] = merged[-1][0], max(end, merged[-1][1])
        else:
            merged.append((start, end))
    return merged


def _subtract(
    ranges: Sequence[tuple[float, float]], protected: Sequence[tuple[float, float]]
) -> list[tuple[float, float]]:
    remaining = list(ranges)
    for a, b in _merge(protected):
        result: list[tuple[float, float]] = []
        for start, end in remaining:
            if end <= a or b <= start:
                result.append((start, end))
            else:
                if start < a:
                    result.append((start, a))
                if b < end:
                    result.append((b, end))
        remaining = result
    return remaining


def cleanup_cuts(
    words: Sequence[dict[str, Any]],
    start: float,
    end: float,
    protected: Sequence[tuple[float, float]] = (),
) -> list[tuple[float, float]]:
    ordered = sorted(
        [
            w
            for w in words
            if math.isfinite(w["start"])
            and math.isfinite(w["end"])
            and w["end"] > w["start"]
            and w["end"] > start
            and w["start"] < end
        ],
        key=lambda w: (w["start"], w["end"]),
    )
    if not ordered:
        return []
    fillers: list[dict[str, Any]] = []
    speech: list[dict[str, Any]] = []
    for index, word in enumerate(ordered):
        text = re.sub(r"[^\wá]", "", str(word.get("text", "")).lower())
        before = ordered[index - 1]["end"] if index else start
        after = ordered[index + 1]["start"] if index + 1 < len(ordered) else end
        ambiguous = text in {"hm", "ah", "á", "eh", "um"}
        hesitation = not ambiguous or max(word["start"] - before, after - word["end"]) >= 0.25
        if (
            _FILLER.fullmatch(text)
            and float(word.get("probability", 1)) >= 0.5
            and hesitation
            and word["end"] - word["start"] <= 2.5
        ):
            fillers.append(word)
        else:
            speech.append(word)
    cuts = [(max(start, w["start"] - 0.04), min(end, w["end"] + 0.04)) for w in fillers]
    cursor = start
    for word in speech:
        if word["start"] - cursor > (EDGE_MIN if cursor == start else PAUSE_MIN):
            left = cursor + PAUSE_KEEP if cursor > start else start
            cuts.append((left, word["start"] - PAUSE_KEEP))
        cursor = max(cursor, word["end"])
    if end - cursor > EDGE_MIN:
        cuts.append((cursor + PAUSE_KEEP, end))
    # Protect even overlapping ASR words and word tails, not just organizer keep ranges.
    guarded = [*protected, *((w["start"] - 0.04, w["end"] + 0.04) for w in speech)]
    return [
        (round(max(start, a), 3), round(min(end, b), 3))
        for a, b in _subtract(_merge(cuts), guarded)
        if min(end, b) - max(start, a) >= 0.12
    ]


def clean_highlight(
    highlight: dict[str, Any],
    transcript: dict[str, Any],
    protected: Sequence[tuple[float, float]] = (),
) -> dict[str, Any]:
    words = transcript_words(transcript)
    spans = highlight.get("segments") or [highlight]
    candidates = [
        cut for part in spans for cut in cleanup_cuts(words, part["start"], part["end"], protected)
    ]
    if not candidates:
        return highlight
    # Bound extra render parts and keep the result editable by the web timeline.
    cuts = sorted(
        sorted(candidates, key=lambda r: r[1] - r[0], reverse=True)[: max(0, 100 - len(spans))]
    )
    retained: list[dict[str, float]] = []
    for part in spans:
        start, end = float(part["start"]), float(part["end"])
        local = [
            (
                max(start, math.ceil(a * FPS - 1e-6) / FPS),
                min(end, math.floor(b * FPS + 1e-6) / FPS),
            )
            for a, b in cuts
            if a < end and start < b
        ]
        for a, b in _subtract([(start, end)], local):
            if b - a >= 1 / FPS - 1e-6:
                retained.append({"start": a, "end": b})
    if sum(p["end"] - p["start"] for p in retained) < 0.5:
        raise StageError("no_highlights", "no speech remains after reel cleanup", retryable=False)
    return {**highlight, "segments": retained}
