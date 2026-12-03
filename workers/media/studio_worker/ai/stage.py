"""Stage ai_editorial: AI proposals for cuts, clips, chapters and YouTube metadata."""

from __future__ import annotations

import json

from pydantic import ValidationError

from studio_worker.ai.editorial import EditorialInputs, run_editorial
from studio_worker.ai.provider import AIProviderError
from studio_worker.contracts.youtube import Youtube
from studio_worker.pipeline.editorial import load_chapters, validate_highlights
from studio_worker.pipeline.inputs import recording_profile
from studio_worker.pipeline.publish import publish
from studio_worker.pipeline.reel_settings import reel_limits
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import validate_decisions
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_json
from studio_worker.runtime.stages import StageContext, StageError


def main_duration(ctx: StageContext) -> float:
    probe = read_manifest(ctx.workspace, "probe.json")
    role = read_manifest(ctx.workspace, "audio.json")["source_role"]
    return float(probe["sources"][role]["duration"])


def ai_editorial(ctx: StageContext, services: StageServices) -> None:
    from studio_worker.pipeline.revision import restore, revision

    if revision(ctx) is True:
        if not restore(
            ctx,
            services,
            "metadata",
            "highlights.validated.json",
            target="highlights.json",
            required=False,
        ):
            restore(ctx, services, "metadata", "highlights.json")
        restore(ctx, services, "metadata", "chapters.json")
        restore(ctx, services, "metadata", "youtube.json", required=False)
        restore(ctx, services, "metadata", "ai.json", required=False)
        return
    if services.llm is None or services.ai is None:
        raise StageError("ai_not_configured", "AI_PROVIDER is not configured", retryable=False)
    work = work_dir(ctx.workspace)
    transcript = json.loads((work / "transcript.json").read_text(encoding="utf-8"))
    _, recording = recording_profile(ctx)
    duration = main_duration(ctx)
    reel_settings = recording.get("reelSettings") or {}
    reel_min, reel_max = reel_limits(recording, ctx.settings)
    inputs = EditorialInputs(
        transcript=transcript,
        main_duration=duration,
        language=str(recording.get("language") or "cs"),
        vocabulary=[str(v) for v in recording.get("vocabulary", [])],
        instructions=str(recording.get("editorialInstructions") or ""),
        automatic=recording.get("mode") == "automatic",
        reel_min=reel_min,
        reel_max=reel_max,
        reels_count=int(reel_settings.get("count", services.ai.reels_count))
        if "reels" in recording.get("outputs", [])
        else 0,
        reel_mode=str(reel_settings.get("mode", "sections")),
        chunk_chars=services.ai.chunk_chars,
        max_retries=services.ai.max_retries,
    )
    try:
        result = run_editorial(inputs, services.llm)
    except AIProviderError as error:
        raise StageError("ai_unavailable", str(error), retryable=True) from error

    # Everything written below passes the same validation as human edits would.
    decisions = {"version": 1, "decisions": result.decisions}
    validate_decisions(decisions, duration)
    write_json(work / "edit_decisions.ai.json", decisions)
    highlights = {"version": 1, "highlights": result.highlights}
    validate_highlights(
        highlights, transcript, min_seconds=inputs.reel_min, max_seconds=inputs.reel_max
    )
    write_json(work / "highlights.json", highlights)
    write_json(work / "chapters.json", {"version": 1, "chapters": result.chapters})
    load_chapters(ctx.workspace, duration)
    if result.youtube is not None:
        try:
            Youtube.model_validate(result.youtube)
        except ValidationError:
            result.review_reasons.append("YouTube metadata did not pass validation")
        else:
            write_json(work / "youtube.json", result.youtube)
    provenance = result.provenance(services.llm, getattr(services.llm, "parameters", dict)())
    write_json(work / "ai.json", provenance)
    for name, kind in (
        ("highlights.json", "highlights"),
        ("chapters.json", "metadata"),
        ("youtube.json", "metadata"),
        ("ai.json", "metadata"),
    ):
        if (work / name).exists():
            publish(
                ctx, services, work / name, kind=kind, area="outputs", segments=("metadata", name)
            )
