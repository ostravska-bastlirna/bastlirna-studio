"""Repair collapsed word timestamps from faster-whisper.

Whisper sometimes squeezes words to (almost) zero length, typically abbreviations and
English terms at the end of a segment ("Full HD, 30 fps"). Such words are never
protected by speech cleanup and never revealed in kinetic captions. A collapsed word
shares the time of the word before it; the shared span grows into the following
silence when it is too short, and is split by character count.

Idempotent and order-preserving: words keep their text and probability; only start
and end change, and never past the next word's start or the given limit.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

COLLAPSED = 0.04  # seconds; shorter words count as collapsed
MIN_WORD = 0.12  # target length of a repaired word when silence allows it


def _weight(text: str) -> int:
    return max(len(text.strip(".,!?…:;\"'()")), 1)


def repair_word_times(
    words: Sequence[dict[str, Any]], limit: float | None = None
) -> list[dict[str, Any]]:
    """Return copies of `words` with collapsed words given real duration.

    `limit` bounds the last word (the next segment start or the audio end).
    """
    items = [dict(w) for w in words]
    previous_start = float("-inf")
    for item in items:  # Whisper times are almost always monotonic; make sure.
        item["start"] = max(float(item["start"]), previous_start)
        item["end"] = max(float(item["end"]), item["start"])
        previous_start = item["start"]
    if not any(w["end"] - w["start"] < COLLAPSED for w in items):
        return items

    index = 0
    while index < len(items):
        head = index
        index += 1
        while index < len(items) and items[index]["end"] - items[index]["start"] < COLLAPSED:
            index += 1
        run = items[head:index]
        if len(run) == 1 and run[0]["end"] - run[0]["start"] >= COLLAPSED:
            continue
        start = run[0]["start"]
        end = max(w["end"] for w in run)
        ceiling = items[index]["start"] if index < len(items) else limit
        needed = start + MIN_WORD * len(run)
        if end < needed:
            end = needed if ceiling is None else max(end, min(needed, ceiling))
        weights = [_weight(str(w["text"])) for w in run]
        total = sum(weights)
        cursor = start
        for word, weight in zip(run, weights, strict=True):
            word["start"] = round(cursor, 3)
            cursor += (end - start) * weight / total
            word["end"] = round(cursor, 3)
        run[-1]["end"] = round(end, 3)
    return items


def transcript_words(transcript: dict[str, Any]) -> list[dict[str, Any]]:
    """All words of a transcript, repaired per segment (safe for stored transcripts)."""
    segments = transcript["segments"]
    words: list[dict[str, Any]] = []
    for index, segment in enumerate(segments):
        following = segments[index + 1].get("start") if index + 1 < len(segments) else None
        limit = following if following is not None else segment.get("end")
        words.extend(repair_word_times(segment["words"], limit))
    return words
