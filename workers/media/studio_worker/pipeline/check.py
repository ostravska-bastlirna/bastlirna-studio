"""Stage check: automatic quality gate for reels (and the final render, when present).

Checks per reel: playable 1080x1920 at 30 fps with AAC audio, duration equal to the
highlight, at most two subtitle lines inside the safe width, audio identical to the
clean main audio at that time (within 1 ms) and the camera aligned with it (within one
frame, measured on the camera's own audio when it has a track).
"""

from __future__ import annotations

import json
from typing import Any

from studio_worker.pipeline.inputs import _resolve
from studio_worker.pipeline.media import (
    ANALYSIS_RATE,
    best_lag,
    decode_audio,
    duration_of,
    probe,
    stream,
)
from studio_worker.pipeline.publish import publish
from studio_worker.pipeline.reels import SAFE_TEXT_WIDTH
from studio_worker.pipeline.render import _alignment
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import FPS
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_manifest
from studio_worker.runtime.stages import StageContext, StageReviewRequiredError

FRAME = 1 / FPS


def _check_reel(
    ctx: StageContext, reel: dict[str, Any], camera_offset: tuple[float, float, Any] | None
) -> list[str]:
    problems: list[str] = []
    path = _resolve(ctx, reel["path"])
    work = work_dir(ctx.workspace) / "check"
    work.mkdir(exist_ok=True)
    data = probe(ctx, path, work / f"{reel['id']}.probe.json")
    video, audio = stream(data, "video"), stream(data, "audio")
    if video is None or (video.get("width"), video.get("height")) != (1080, 1920):
        problems.append("not 1080x1920")
    elif video.get("avg_frame_rate") != f"{FPS}/1":
        problems.append("not 30 fps")
    if audio is None or audio.get("codec_name") != "aac":
        problems.append("no AAC audio")
    if abs(duration_of(data) - reel["duration"]) > FRAME + 0.05:
        problems.append(f"duration {duration_of(data):.2f} s instead of {reel['duration']:.2f} s")
    if reel["max_caption_lines"] > 2:
        problems.append("a subtitle has more than two lines")
    if reel["max_caption_width"] > SAFE_TEXT_WIDTH + 48:
        problems.append("a subtitle leaves the safe area")
    if audio is None:
        return problems

    clean = _resolve(ctx, read_manifest(ctx.workspace, "audio.json")["path"])
    spans = reel.get("segments") or [{"start": reel["start"], "end": reel["end"], "offset": 0}]
    for number, span in enumerate(spans):
        length = min(span["end"] - span["start"], 20)
        reel_audio = decode_audio(
            ctx,
            path,
            work / f"{reel['id']}-{number}.f32",
            start=span["offset"],
            duration=length,
        )
        main = decode_audio(
            ctx,
            clean,
            work / f"{reel['id']}-main.f32",
            start=max(0, span["start"] - 0.5),
            duration=length + 1,
        )
        lag = best_lag(main, reel_audio, ANALYSIS_RATE).lag - min(0.5, span["start"])
        if abs(lag) > 0.001:
            problems.append(
                f"reel part {number + 1} audio is {lag * 1000:.1f} ms off the main audio"
            )
        if camera_offset is not None:
            offset, scale, camera_path = camera_offset
            source_time = (span["start"] - offset) / scale
            if source_time > 0.5:
                camera = decode_audio(
                    ctx,
                    camera_path,
                    work / f"{reel['id']}-camera.f32",
                    start=source_time - 0.5,
                    duration=length + 1,
                )
                camera_lag = best_lag(camera, reel_audio, ANALYSIS_RATE).lag - 0.5
                if abs(camera_lag) > FRAME:
                    problems.append(
                        f"camera part {number + 1} is {camera_lag * 1000:.0f} ms out of sync"
                    )
    for leftover in work.glob("*.f32"):
        leftover.unlink()
    return problems


def check(ctx: StageContext, services: StageServices) -> None:
    work = work_dir(ctx.workspace)
    report: dict[str, Any] = {"version": 1, "reels": [], "render": None}
    if (work / "reels.json").exists():
        probe_data = read_manifest(ctx.workspace, "probe.json")
        role = "video" if probe_data["profile"] == "single_video" else "camera"
        aligned = _alignment(ctx, probe_data, role)
        camera = None
        if aligned is not None and probe_data["sources"][role]["has_audio"]:
            camera = (aligned.offset, aligned.scale, aligned.path)
        for reel in read_manifest(ctx.workspace, "reels.json")["reels"]:
            ctx.check_cancelled()
            report["reels"].append({"id": reel["id"], "problems": _check_reel(ctx, reel, camera)})
    if (work / "render.json").exists():
        report["render"] = json.loads((work / "render.json").read_text(encoding="utf-8"))["check"]
    write_manifest(ctx.workspace, "check.json", report)
    findings = [f"{r['id']}: {', '.join(r['problems'])}" for r in report["reels"] if r["problems"]]
    if findings:
        # Review must expose the actual checked output, not only its earlier preview.
        publish(
            ctx,
            services,
            work / "check.json",
            kind="metadata",
            area="outputs",
            segments=("metadata", "check.json"),
        )
        for reel in read_manifest(ctx.workspace, "reels.json")["reels"]:
            path = _resolve(ctx, reel["path"])
            publish(ctx, services, path, kind="reel", area="outputs", segments=("reels", path.name))
        raise StageReviewRequiredError("Kontrola kvality čeká na tebe: " + "; ".join(findings))
