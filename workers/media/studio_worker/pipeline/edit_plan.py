"""Stage edit_plan: AI proposals plus automatic pause shortening → edit_decisions.json.

Pause and hesitation cleanup preserves short word-boundary margins.
Pause shortening is conservative, so automatic mode approves it; review mode proposes.
"""

from __future__ import annotations

import json
from itertools import pairwise
from typing import Any

from studio_worker.ai.stage import main_duration
from studio_worker.pipeline.inputs import recording_profile
from studio_worker.pipeline.publish import publish
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.speech_cleanup import PAUSE_KEEP, PAUSE_MIN, cleanup_cuts
from studio_worker.pipeline.timeline import validate_decisions
from studio_worker.pipeline.word_timing import transcript_words
from studio_worker.pipeline.workdir import work_dir, write_json
from studio_worker.runtime.stages import StageContext


def pause_cuts(
    words: list[dict[str, Any]], protected: list[tuple[float, float]]
) -> list[tuple[float, float]]:
    cuts: list[tuple[float, float]] = []
    for previous, current in pairwise(words):
        if current["start"] - previous["end"] <= PAUSE_MIN:
            continue
        start, end = previous["end"] + PAUSE_KEEP, current["start"] - PAUSE_KEEP
        if any(start < b and a < end for a, b in protected):
            continue  # already inside an AI cut
        cuts.append((round(start, 3), round(end, 3)))
    return cuts


def edit_plan(ctx: StageContext, services: StageServices) -> None:
    from studio_worker.pipeline.revision import restore, revision

    if revision(ctx) is True:
        restore(ctx, services, "metadata", "edit_decisions.json")
        validate_decisions(
            json.loads((work_dir(ctx.workspace) / "edit_decisions.json").read_text()),
            main_duration(ctx),
        )
        return
    work = work_dir(ctx.workspace)
    duration = main_duration(ctx)
    ai_path = work / "edit_decisions.ai.json"
    ai = json.loads(ai_path.read_text(encoding="utf-8"))["decisions"] if ai_path.exists() else []
    transcript = json.loads((work / "transcript.json").read_text(encoding="utf-8"))
    words = transcript_words(transcript)
    _, recording = recording_profile(ctx)
    status = "approved" if recording.get("mode") == "automatic" else "proposed"
    protected = [(d["start"], d["end"]) for d in ai if d["type"] != "keep"]
    decisions = [dict(d) for d in ai]
    for start, end in cleanup_cuts(words, 0.0, duration, protected):
        decisions.append(
            {
                "type": "pause",
                "start": start,
                "end": end,
                "reason": "pauza nebo zaváhání",
                "source": "auto",
                "status": status,
            }
        )
    decisions.sort(key=lambda d: (d["start"], d["end"]))
    for number, decision in enumerate(decisions, start=1):
        decision["id"] = f"E{number:03d}"
    plan = {"version": 1, "decisions": decisions}
    validate_decisions(plan, duration)
    write_json(work / "edit_decisions.json", plan)
    publish(
        ctx,
        services,
        work / "edit_decisions.json",
        kind="edit_decisions",
        area="outputs",
        segments=("metadata", "edit_decisions.json"),
    )
