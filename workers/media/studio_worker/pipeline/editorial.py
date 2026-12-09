"""Editorial inputs (chapters, highlights) validated against the transcript.

Editorial JSON comes from the AI stage or from a person in review; both are untrusted.
Times must agree with the referenced transcript sentences, so invented timestamps are
rejected rather than silently used.
"""

from __future__ import annotations

import json
from itertools import pairwise
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from studio_worker.contracts.chapters import Chapters
from studio_worker.contracts.highlights import Highlights
from studio_worker.pipeline.inputs import recording_profile
from studio_worker.pipeline.reel_settings import reel_limits
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_manifest
from studio_worker.runtime.stages import StageContext, StageError

TIME_TOLERANCE = 0.5  # seconds between a declared time and its sentence boundary


def _invalid(code: str, message: str) -> StageError:
    return StageError(code, message, retryable=False)


def load_chapters(workspace: Path, main_duration: float) -> list[dict[str, Any]]:
    path = work_dir(workspace) / "chapters.json"
    if not path.exists():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    try:
        Chapters.model_validate(data)
    except ValidationError as error:
        raise _invalid("invalid_chapters", f"{error.error_count()} contract errors") from error
    chapters: list[dict[str, Any]] = sorted(data["chapters"], key=lambda c: c["start"])
    for chapter in chapters:
        if chapter["start"] > main_duration:
            raise _invalid("invalid_chapters", f"chapter {chapter['title']!r} starts after the end")
    return chapters


def validate_highlights(
    data: dict[str, Any], transcript: dict[str, Any], *, min_seconds: float, max_seconds: float
) -> list[dict[str, Any]]:
    try:
        Highlights.model_validate(data)
    except ValidationError as error:
        raise _invalid("invalid_highlights", f"{error.error_count()} contract errors") from error
    sentences = {s["id"]: s for s in transcript["sentences"]}
    order = {s["id"]: i for i, s in enumerate(transcript["sentences"])}
    seen: set[str] = set()
    result: list[dict[str, Any]] = []
    for item in data["highlights"]:
        if item["id"] in seen:
            raise _invalid("invalid_highlights", f"duplicate {item['id']}")
        seen.add(item["id"])
        if item.get("segments"):
            parts = validate_highlights(
                {
                    "version": 1,
                    "highlights": [
                        {
                            **{k: v for k, v in item.items() if k != "segments"},
                            **part,
                            "id": f"H{number:02d}",
                        }
                        for number, part in enumerate(item["segments"], start=1)
                    ],
                },
                transcript,
                min_seconds=0.01,
                max_seconds=max_seconds,
            )
            if any(b["start"] < a["end"] for a, b in pairwise(parts)):
                raise _invalid("invalid_highlights", "montage ranges overlap or are out of order")
            duration = sum(p["end"] - p["start"] for p in parts)
            if not min_seconds <= duration <= max_seconds:
                raise _invalid("invalid_highlights", "montage duration is outside the reel limits")
            if (item["startSentenceId"], item["endSentenceId"]) != (
                parts[0]["startSentenceId"],
                parts[-1]["endSentenceId"],
            ):
                raise _invalid("invalid_highlights", "montage outer sentence bounds do not match")
            if (
                abs(item["start"] - parts[0]["start"]) > TIME_TOLERANCE
                or abs(item["end"] - parts[-1]["end"]) > TIME_TOLERANCE
            ):
                raise _invalid("invalid_highlights", "montage outer times do not match")
            result.append(
                {
                    **item,
                    "start": parts[0]["start"],
                    "end": parts[-1]["end"],
                    "segments": [
                        {k: p[k] for k in ("start", "end", "startSentenceId", "endSentenceId")}
                        for p in parts
                    ],
                }
            )
            continue
        first, last = sentences.get(item["startSentenceId"]), sentences.get(item["endSentenceId"])
        if first is None or last is None:
            raise _invalid("invalid_highlights", f"{item['id']} references unknown sentences")
        if order[item["endSentenceId"]] < order[item["startSentenceId"]]:
            raise _invalid("invalid_highlights", f"{item['id']} ends before it starts")
        start, end = float(first["start"]), float(last["end"])
        if abs(item["start"] - start) > TIME_TOLERANCE or abs(item["end"] - end) > TIME_TOLERANCE:
            raise _invalid("invalid_highlights", f"{item['id']} times do not match its sentences")
        if not min_seconds <= end - start <= max_seconds:
            raise _invalid(
                "invalid_highlights",
                f"{item['id']} lasts {end - start:.1f} s, "
                f"allowed {min_seconds:g}-{max_seconds:g} s",
            )
        # Snap to the word boundaries of the referenced sentences.
        result.append({**item, "start": start, "end": end})
    return result


def _no_highlights(workspace: Path) -> StageError:
    """The failure for an empty proposal, with the AI stage's reasons when it left any.

    "No clip candidates" alone hides the cause, for example a montage that the moments
    found were too short to fill. The reasons are fixed texts written by the AI stage,
    never model output, so they are safe to show and log.
    """
    message = "no clip candidates for reels"
    path = work_dir(workspace) / "ai.json"
    try:
        reasons = json.loads(path.read_text(encoding="utf-8")).get("review_reasons")
    except (OSError, ValueError, AttributeError):
        reasons = None
    if isinstance(reasons, list):
        details = [
            r for r in reasons if isinstance(r, str) and r and r != "no usable clip candidates"
        ]
        if details:
            message = f"{message}: {'; '.join(details)}"[:500]
    return _invalid("no_highlights", message)


def highlights(ctx: StageContext, _services: StageServices) -> None:
    path = work_dir(ctx.workspace) / "highlights.json"
    if not path.exists():
        from studio_worker.pipeline.revision import restore, revision

        if revision(ctx) is True:
            restore(
                ctx, _services, "metadata", "highlights.validated.json", target="highlights.json"
            )
    if not path.exists():
        raise _invalid("missing_editorial_input", "highlights.json has not been produced yet")
    transcript = json.loads(
        (work_dir(ctx.workspace) / "transcript.json").read_text(encoding="utf-8")
    )
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and data.get("highlights") == []:
        # An empty proposal needs no recording-specific duration lookup, but still
        # has to pass the contract before reporting the missing candidates.
        validate_highlights(
            data,
            transcript,
            min_seconds=ctx.settings.reel_min_seconds,
            max_seconds=ctx.settings.reel_max_seconds,
        )
        raise _no_highlights(ctx.workspace)
    _, recording = recording_profile(ctx)
    reel_min, reel_max = reel_limits(recording, ctx.settings)
    validated = validate_highlights(
        data,
        transcript,
        min_seconds=reel_min,
        max_seconds=reel_max,
    )
    if not validated:
        # Reels were requested but there is nothing to cut them from. Fail here, before
        # review, instead of finishing the recording with zero reels.
        raise _no_highlights(ctx.workspace)
    read_manifest(ctx.workspace, "audio.json")  # the clean audio the reels will use must exist
    write_manifest(
        ctx.workspace, "highlights.validated.json", {"version": 1, "highlights": validated}
    )
