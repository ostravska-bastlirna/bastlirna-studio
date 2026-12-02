"""Stages previews and reels: vertical 1080x1920 clips with burned-in subtitles.

Layout (derived from docs/brand.md, awaiting approval Q11): camera on top, the screen
below when it is available and synchronized, otherwise the camera fills the frame; a
speaker bar at the bottom. Camera frames are aligned exactly like the final render.
`previews` renders every validated candidate at half size for review; `reels` renders
only the selected ones at full quality.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

from studio_worker.jobs.db import connect
from studio_worker.jobs.highlights import (
    caption_override,
    selected_ids,
    store_candidates,
    store_caption_track,
)
from studio_worker.jobs.queue import Progress
from studio_worker.pipeline.captions import (
    BOX,
    TEXT,
    build_captions,
    build_edited_captions,
    load_font,
    render_caption,
)
from studio_worker.pipeline.composition import BACKGROUND
from studio_worker.pipeline.inputs import _relative, _resolve, recording_profile
from studio_worker.pipeline.media import ffmpeg
from studio_worker.pipeline.publish import publish
from studio_worker.pipeline.render import Alignment, _alignment, _window
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import FPS, Segment
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_manifest
from studio_worker.runtime.stages import StageContext, StageError

WIDTH, HEIGHT = 1080, 1920
HALF = 960
BAR_HEIGHT = 160
# Captions sit centered on the seam between camera and screen (middle of the safe zone),
# so they cover neither the speaker's face nor the slide content.
CAPTION_CENTER_Y = HALF
SIDE_MARGIN = 60
SAFE_TEXT_WIDTH = WIDTH - 2 * SIDE_MARGIN - 48


@dataclass(frozen=True)
class Quality:
    name: str
    scale: float
    crf: str
    folder: str


FULL = Quality("reel", 1.0, "20", "reels")
PREVIEW = Quality("preview", 0.5, "30", "previews")


def _speaker_bar(name: str, path: Path) -> None:
    font = load_font(44)
    image = Image.new("RGBA", (WIDTH, BAR_HEIGHT), BOX)
    draw = ImageDraw.Draw(image)
    draw.text((SIDE_MARGIN, (BAR_HEIGHT - 44) / 2), name[:60], font=font, fill=TEXT)
    image.save(path)


def _words(transcript: dict[str, Any], start: float, end: float) -> list[dict[str, Any]]:
    return [
        word
        for segment in transcript["segments"]
        for word in segment["words"]
        if word["start"] >= start - 0.01 and word["end"] <= end + 0.01
    ]


def _graph(
    sources: list[tuple[int, str, Alignment, float]],
    captions: list[tuple[int, float, float, int, int]],
    bar_input: int,
    duration: float,
    quality: Quality,
) -> str:
    parts = [f"color=c={BACKGROUND}:s={WIDTH}x{HEIGHT}:r={FPS}:d={duration:.6f}[bg]"]
    layer = "bg"
    with_screen = any(role == "screen" for _, role, _, _ in sources)
    for index, role, source, lead in sources:
        timing = f"setpts=PTS*{source.scale:.9f},fps={FPS}"
        if role == "screen":
            box, y = (
                f"scale={WIDTH}:{HALF}:force_original_aspect_ratio=decrease,pad={WIDTH}:{HALF}:(ow-iw)/2:0:color={BACKGROUND}",
                HALF,
            )
        elif with_screen:
            box, y = (
                f"scale={WIDTH}:{HALF}:force_original_aspect_ratio=increase,crop={WIDTH}:{HALF}",
                0,
            )
        else:
            box, y = (
                f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase,crop={WIDTH}:{HEIGHT}",
                0,
            )
        parts.append(f"[{index}:v]{timing},{box},setpts=PTS+{lead:.6f}/TB[v{index}]")
        parts.append(f"[{layer}][v{index}]overlay=x=0:y={y}:eof_action=pass[l{index}]")
        layer = f"l{index}"
    parts.append(f"[{layer}][{bar_input}:v]overlay=x=0:y={HEIGHT - BAR_HEIGHT}[bar]")
    layer = "bar"
    for index, start, end, width, height in captions:
        x = (WIDTH - width) // 2
        y = CAPTION_CENTER_Y - height // 2
        parts.append(
            f"[{layer}][{index}:v]overlay=x={x}:y={y}:enable='between(t,{start:.3f},{end:.3f})'[c{index}]"
        )
        layer = f"c{index}"
    size = (
        f"scale={int(WIDTH * quality.scale)}:{int(HEIGHT * quality.scale)},"
        if quality.scale != 1
        else ""
    )
    parts.append(f"[{layer}]{size}format=yuv420p[out]")
    return ";\n".join(parts) + "\n"


def _render_reel(
    ctx: StageContext,
    highlight: dict[str, Any],
    sources: list[tuple[str, Alignment]],
    transcript: dict[str, Any],
    clean: Path,
    speaker: str,
    quality: Quality,
    edited_cues: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    if highlight.get("segments"):
        return _render_montage(
            ctx, highlight, sources, transcript, clean, speaker, quality, edited_cues
        )
    start, end = float(highlight["start"]), float(highlight["end"])
    duration = round((end - start) * FPS) / FPS
    segment = Segment(main_start=start, main_end=start + duration, video_start=0.0)
    folder = work_dir(ctx.workspace) / quality.folder / highlight["id"]
    folder.mkdir(parents=True, exist_ok=True)
    for stale in folder.glob("*"):
        stale.unlink()

    inputs: list[str] = []
    video_sources: list[tuple[int, str, Alignment, float]] = []
    for role, source in sources:
        window = _window(segment, source)
        if window is None:
            continue
        seek, length, lead = window
        inputs += ["-ss", f"{seek:.6f}", "-t", f"{length:.6f}", "-i", str(source.path)]
        video_sources.append((len(video_sources), role, source, lead))
    if not video_sources:
        raise StageError(
            "invalid_input", "no video covers the selected reel range", retryable=False
        )
    audio_input = len(video_sources)
    inputs += ["-ss", f"{start:.6f}", "-t", f"{duration:.6f}", "-i", str(clean)]
    bar = folder / "bar.png"
    _speaker_bar(speaker, bar)
    inputs += ["-i", str(bar)]
    bar_input = audio_input + 1

    font = load_font()
    if edited_cues is not None:
        captions = build_edited_captions(
            edited_cues,
            font=font,
            max_width=SAFE_TEXT_WIDTH,
            keywords=highlight.get("keywords", []),
        )
    else:
        captions = build_captions(
            _words(transcript, start, end),
            offset=start,
            font=font,
            max_width=SAFE_TEXT_WIDTH,
            keywords=highlight.get("keywords", []),
        )
    caption_inputs: list[tuple[int, float, float, int, int]] = []
    widths: list[int] = []
    for number, caption in enumerate(captions):
        png = folder / f"caption-{number:03d}.png"
        width, height = render_caption(caption, font, png)
        widths.append(width)
        inputs += ["-i", str(png)]
        caption_inputs.append(
            (bar_input + 1 + number, caption.start, min(caption.end, duration), width, height)
        )

    graph = folder / "graph.txt"
    graph.write_text(
        _graph(video_sources, caption_inputs, bar_input, duration, quality), encoding="utf-8"
    )
    output_dir = (
        ctx.workspace / "output" / quality.folder
        if quality is FULL
        else work_dir(ctx.workspace) / quality.folder
    )
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"{highlight['id'].lower()}-{highlight['slug']}.mp4"
    ffmpeg(
        ctx, *inputs, "-/filter_complex", str(graph),
        "-map", "[out]", "-map", f"{audio_input}:a",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", quality.crf, "-pix_fmt", "yuv420p",
        "-r", str(FPS), "-c:a", "aac", "-b:a", "160k", "-ac", "2",
        "-frames:v", str(round(duration * FPS)), "-movflags", "+faststart", str(output),
        log_name=f"{quality.name}-{highlight['id']}",
    )  # fmt: skip
    return {
        "id": highlight["id"],
        "slug": highlight["slug"],
        "path": _relative(ctx, output),
        "start": start,
        "end": start + duration,
        "duration": duration,
        "width": int(WIDTH * quality.scale),
        "height": int(HEIGHT * quality.scale),
        "captions": len(captions),
        "caption_cues": [
            {
                "start": c.start,
                "end": min(c.end, duration),
                "text": " ".join(t for line in c.lines for t, _ in line),
            }
            for c in captions
        ],
        "max_caption_lines": max((len(c.lines) for c in captions), default=0),
        "max_caption_width": max(widths, default=0),
        "layout": "screen_camera"
        if any(r == "screen" for _, r, _, _ in video_sources)
        else "camera",
    }


def _render_montage(
    ctx: StageContext,
    highlight: dict[str, Any],
    sources: list[tuple[str, Alignment]],
    transcript: dict[str, Any],
    clean: Path,
    speaker: str,
    quality: Quality,
    edited_cues: list[dict[str, Any]] | None,
) -> dict[str, Any]:
    # Render video parts with the existing framing/caption pipeline; assemble clean
    # source audio separately so AAC priming never accumulates at the cuts.
    part_quality = Quality(quality.name, quality.scale, quality.crf, f"{quality.folder}-parts")
    parts: list[dict[str, Any]] = []
    offset = 0.0
    for number, span in enumerate(highlight["segments"], start=1):
        ctx.check_cancelled()
        duration = round((span["end"] - span["start"]) * FPS) / FPS
        cues = (
            None
            if edited_cues is None
            else [
                {
                    "start": max(0, c["start"] - offset),
                    "end": min(duration, c["end"] - offset),
                    "text": c["text"],
                }
                for c in edited_cues
                if c["end"] > offset and c["start"] < offset + duration
            ]
        )
        item = {
            **{k: v for k, v in highlight.items() if k != "segments"},
            **span,
            "id": f"{highlight['id']}-{number:02d}",
        }
        part = _render_reel(ctx, item, sources, transcript, clean, speaker, part_quality, cues)
        parts.append({**part, "offset": offset})
        offset += part["duration"]
    folder = work_dir(ctx.workspace) / quality.folder / highlight["id"]
    folder.mkdir(parents=True, exist_ok=True)
    listing = folder / "parts.txt"
    # File paths contain only worker-controlled recording/highlight IDs and slugs.
    listing.write_text(
        "".join(f"file '{_resolve(ctx, p['path'])}'\n" for p in parts), encoding="utf-8"
    )
    audio = []
    for i, part in enumerate(parts):
        audio.append(
            f"[1:a]atrim=start={part['start']:.6f}:duration={part['duration']:.6f},"
            f"asetpts=PTS-STARTPTS[a{i}]"
        )
    audio.append(
        "".join(f"[a{i}]" for i in range(len(parts))) + f"concat=n={len(parts)}:v=0:a=1[audio]"
    )
    output_dir = ctx.workspace / "output" / quality.folder if quality is FULL else folder.parent
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"{highlight['id'].lower()}-{highlight['slug']}.mp4"
    ffmpeg(
        ctx,
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(listing),
        "-i",
        str(clean),
        "-filter_complex",
        ";".join(audio),
        "-map",
        "0:v",
        "-map",
        "[audio]",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "-b:a",
        "160k",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        str(output),
        log_name=f"{quality.name}-{highlight['id']}",
    )
    return {
        **parts[0],
        "id": highlight["id"],
        "slug": highlight["slug"],
        "path": _relative(ctx, output),
        "end": parts[-1]["end"],
        "duration": offset,
        "segments": [{"start": p["start"], "end": p["end"], "offset": p["offset"]} for p in parts],
        "captions": sum(p["captions"] for p in parts),
        "caption_cues": [
            {**c, "start": c["start"] + p["offset"], "end": c["end"] + p["offset"]}
            for p in parts
            for c in p["caption_cues"]
        ],
        "max_caption_lines": max(p["max_caption_lines"] for p in parts),
        "max_caption_width": max(p["max_caption_width"] for p in parts),
    }


def _reel_sources(ctx: StageContext) -> list[tuple[str, Alignment]]:
    probe_data = read_manifest(ctx.workspace, "probe.json")
    camera_role = "video" if probe_data["profile"] == "single_video" else "camera"
    sources: list[tuple[str, Alignment]] = []
    try:
        screen = _alignment(ctx, probe_data, "screen")
    except StageError:
        screen = None  # reels fall back to camera only when the screen is not synchronized
    if screen is not None:
        sources.append(("screen", screen))
    camera = _alignment(ctx, probe_data, camera_role)
    if camera is None:
        raise StageError("invalid_input", "no camera source for reels", retryable=False)
    sources.append((camera_role, camera))
    return sources


def _run(ctx: StageContext, services: StageServices, quality: Quality, only_selected: bool) -> None:
    candidates = read_manifest(ctx.workspace, "highlights.validated.json")["highlights"]
    conn = connect(ctx.settings.database_path)
    try:
        chosen_ids = selected_ids(conn, ctx.claim.recording_id)
        edits = {h["id"]: caption_override(conn, ctx.claim.recording_id, h) for h in candidates}
    finally:
        conn.close()
    if chosen_ids is not None:
        candidates = [{**h, "selected": h["id"] in chosen_ids} for h in candidates]
    if only_selected:
        # Without stored candidates (older recordings) the AI proposal decides.
        chosen = [
            h
            for h in candidates
            if (h["id"] in chosen_ids if chosen_ids is not None else h.get("selected"))
        ]
    else:
        chosen = candidates
    if only_selected and not chosen:
        # Reels were requested; finishing with none would look like a success.
        raise StageError("no_reels_selected", "no highlight is selected for reels", retryable=False)
    transcript = json.loads(
        (work_dir(ctx.workspace) / "transcript.json").read_text(encoding="utf-8")
    )
    clean = _resolve(ctx, read_manifest(ctx.workspace, "audio.json")["path"])
    _, recording = recording_profile(ctx)
    speaker = str(recording.get("speakerName") or "")
    sources = _reel_sources(ctx)
    if only_selected:
        # A revision can deselect clips or change the output count. Persist must not
        # republish MP4s left by the previous render.
        for stale in (ctx.workspace / "output" / quality.folder).glob("*.mp4"):
            stale.unlink()
    results = []
    for number, highlight in enumerate(chosen, start=1):
        ctx.check_cancelled()
        result = _render_reel(
            ctx, highlight, sources, transcript, clean, speaker, quality, edits.get(highlight["id"])
        )
        if quality is PREVIEW:
            # Reviewers watch previews in the web app before any final render exists.
            path = _resolve(ctx, result["path"])
            result["key"] = publish(
                ctx, services, path, kind="preview", area="previews", segments=("reels", path.name)
            ).key
        results.append(result)
        ctx.report_progress(Progress(completed=number, total=max(len(chosen), 1), unit="items"))
    write_manifest(ctx.workspace, f"{quality.folder}.json", {"version": 1, quality.folder: results})
    if quality is PREVIEW:
        # Review lists these candidates with their previews and lets people change the
        # selection; the reels stage reads it back.
        conn = connect(ctx.settings.database_path)
        try:
            for highlight, result in zip(chosen, results, strict=True):
                store_caption_track(conn, ctx.claim.recording_id, highlight, result["caption_cues"])
            store_candidates(
                conn, ctx.claim.recording_id, chosen, {r["id"]: r["key"] for r in results}
            )
        finally:
            conn.close()


def previews(ctx: StageContext, services: StageServices) -> None:
    _run(ctx, services, PREVIEW, only_selected=False)


def reels(ctx: StageContext, services: StageServices) -> None:
    _run(ctx, services, FULL, only_selected=True)
