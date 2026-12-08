"""Stages previews and reels: vertical 1080x1920 clips with kinetic subtitles.

Layout (derived from docs/brand.md, awaiting approval Q11): camera on top, the screen
below when it is available and synchronized, otherwise the stabilized camera fills the
frame. On top sits one graphics track from `reel_graphics`: a title strip with a
progress trace, word-by-word subtitles, a short speaker card and a logo card at the end.
Montage parts join with direct cuts. Camera frames are aligned exactly like the
final render. `previews` renders every validated candidate at half size for review;
`reels` renders only the selected ones at full quality.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from studio_worker.jobs.db import connect
from studio_worker.jobs.highlights import (
    caption_override,
    selected_ids,
    store_candidates,
    store_caption_track,
)
from studio_worker.jobs.queue import Progress
from studio_worker.pipeline.audio_splice import edge_fades, splice_graph
from studio_worker.pipeline.brand import Talk, talk_of
from studio_worker.pipeline.captions import build_captions, build_edited_captions, load_font
from studio_worker.pipeline.composition import BACKGROUND
from studio_worker.pipeline.inputs import _relative, _resolve, recording_profile
from studio_worker.pipeline.media import ffmpeg
from studio_worker.pipeline.publish import publish
from studio_worker.pipeline.reel_graphics import (
    OUTRO_SECONDS,
    Part,
    Track,
    progress_filter,
    render_track,
)
from studio_worker.pipeline.render import Alignment, _alignment, _window
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.speech_cleanup import clean_highlight
from studio_worker.pipeline.timeline import FPS, Segment
from studio_worker.pipeline.word_timing import transcript_words
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_manifest
from studio_worker.runtime.stages import StageContext, StageError

WIDTH, HEIGHT = 1080, 1920
HALF = 960
SIDE_MARGIN = 60
SAFE_TEXT_WIDTH = WIDTH - 2 * SIDE_MARGIN - 48
# Handheld phone footage: smooth the shake, then zoom in 5 % so the moving edges that
# deshake fills in stay outside the frame. The screen recording is never stabilized.
STABILIZE = "deshake=rx=32:ry=32:edge=mirror"
OVERSCAN = 1.05


@dataclass(frozen=True)
class Quality:
    name: str
    scale: float
    crf: str
    folder: str


FULL = Quality("reel", 1.0, "20", "reels")
PREVIEW = Quality("preview", 0.5, "30", "previews")


def _words(transcript: dict[str, Any], start: float, end: float) -> list[dict[str, Any]]:
    return [
        word
        for word in transcript_words(transcript)
        if word["start"] >= start - 0.01 and word["end"] <= end + 0.01
    ]


def _even(value: float) -> int:
    return int(round(value / 2) * 2)


def _graph(
    sources: list[tuple[int, str, Alignment, float]],
    track_input: int,
    audio_input: int,
    track: Track,
    part: Part,
    quality: Quality,
    *,
    offset: float,
    total: float,
) -> str:
    parts = [f"color=c={BACKGROUND}:s={WIDTH}x{HEIGHT}:r={FPS}:d={part.duration:.6f}[bg]"]
    layer = "bg"
    with_screen = any(role == "screen" for _, role, _, _ in sources)
    for index, role, source, lead in sources:
        timing = f"setpts=PTS*{source.scale:.9f},fps={FPS}"
        if role == "screen":
            box, y = (
                f"scale={WIDTH}:{HALF}:force_original_aspect_ratio=decrease,pad={WIDTH}:{HALF}:(ow-iw)/2:0:color={BACKGROUND}",
                HALF,
            )
        else:
            height = HALF if with_screen else HEIGHT
            box, y = (
                f"scale={WIDTH}:{height}:force_original_aspect_ratio=increase,crop={WIDTH}:{height},"
                f"{STABILIZE},scale={_even(WIDTH * OVERSCAN)}:{_even(height * OVERSCAN)},"
                f"crop={WIDTH}:{height}",
                0,
            )
        parts.append(f"[{index}:v]{timing},{box},setpts=PTS+{lead:.6f}/TB[v{index}]")
        parts.append(f"[{layer}][v{index}]overlay=x=0:y={y}:eof_action=pass[l{index}]")
        layer = f"l{index}"
    parts.append(f"[{track_input}:v]fps={FPS},format=rgba[track]")
    parts.append(f"[{layer}][track]overlay=x=0:y=0:eof_action=repeat[graphics]")
    parts.append(
        progress_filter("graphics", track, offset=offset, total=total, until=part.speech)
        + "[progress]"
    )
    size = (
        f"scale={int(WIDTH * quality.scale)}:{int(HEIGHT * quality.scale)},"
        if quality.scale != 1
        else ""
    )
    parts.append(f"[progress]{size}format=yuv420p[out]")
    # The end card has no speech: pad the clean audio with silence to the full length.
    parts.append(
        f"[{audio_input}:a]atrim=duration={part.speech:.6f},asetpts=PTS-STARTPTS,"
        f"{edge_fades(part.speech)},apad=whole_dur={part.duration:.6f}[audio]"
    )
    return ";\n".join(parts) + "\n"


def _render_reel(
    ctx: StageContext,
    highlight: dict[str, Any],
    sources: list[tuple[str, Alignment]],
    transcript: dict[str, Any],
    clean: Path,
    talk: Talk,
    quality: Quality,
    edited_cues: list[dict[str, Any]] | None = None,
    *,
    offset: float = 0.0,
    total: float | None = None,
    intro: bool = True,
    outro: bool = True,
) -> dict[str, Any]:
    """One continuous clip. Montage parts pass where they sit in the whole reel."""
    if highlight.get("segments"):
        return _render_montage(
            ctx, highlight, sources, transcript, clean, talk, quality, edited_cues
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
    layout = "screen_camera" if any(r == "screen" for _, r, _, _ in video_sources) else "camera"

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
    part = Part(
        layout=layout,
        speech=duration,
        intro=intro,
        outro=OUTRO_SECONDS if outro else 0.0,
    )
    track = render_track(
        folder,
        title=str(highlight.get("title") or ""),
        talk=talk,
        captions=captions,
        part=part,
        check=ctx.check_cancelled,
    )
    track_input = audio_input + 1
    inputs += ["-f", "concat", "-safe", "0", "-i", str(track.listing)]

    graph = folder / "graph.txt"
    graph.write_text(
        _graph(
            video_sources, track_input, audio_input, track, part, quality,
            offset=offset, total=duration if total is None else total,
        ),
        encoding="utf-8",
    )  # fmt: skip
    output_dir = (
        ctx.workspace / "output" / quality.folder
        if quality is FULL
        else work_dir(ctx.workspace) / quality.folder
    )
    output_dir.mkdir(parents=True, exist_ok=True)
    output = output_dir / f"{highlight['id'].lower()}-{highlight['slug']}.mp4"
    ffmpeg(
        ctx, *inputs, "-/filter_complex", str(graph),
        "-map", "[out]", "-map", "[audio]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", quality.crf, "-pix_fmt", "yuv420p",
        "-r", str(FPS), "-c:a", "aac", "-b:a", "160k", "-ac", "2",
        "-frames:v", str(round(part.duration * FPS)), "-movflags", "+faststart", str(output),
        log_name=f"{quality.name}-{highlight['id']}",
    )  # fmt: skip
    return {
        "id": highlight["id"],
        "slug": highlight["slug"],
        "path": _relative(ctx, output),
        "start": start,
        "end": start + duration,
        "duration": part.duration,
        "outro": part.outro,
        "width": int(WIDTH * quality.scale),
        "height": int(HEIGHT * quality.scale),
        "captions": len(captions),
        "caption_cues": [
            {"start": c.start, "end": min(c.end, duration), "text": c.text} for c in captions
        ],
        "max_caption_lines": max((len(c.lines) for c in captions), default=0),
        "max_caption_width": track.max_caption_width,
        "layout": layout,
    }


def _render_montage(
    ctx: StageContext,
    highlight: dict[str, Any],
    sources: list[tuple[str, Alignment]],
    transcript: dict[str, Any],
    clean: Path,
    talk: Talk,
    quality: Quality,
    edited_cues: list[dict[str, Any]] | None,
) -> dict[str, Any]:
    # Render video parts with the existing framing/caption pipeline; assemble clean
    # source audio separately so AAC priming never accumulates at the cuts.
    part_quality = Quality(quality.name, quality.scale, quality.crf, f"{quality.folder}-parts")
    parts: list[dict[str, Any]] = []
    offset = 0.0
    spans = highlight["segments"]
    # The progress trace and the end card belong to the whole montage, not to a part.
    total = sum(round((s["end"] - s["start"]) * FPS) / FPS for s in spans)
    for number, span in enumerate(spans, start=1):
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
        part = _render_reel(
            ctx, item, sources, transcript, clean, talk, part_quality, cues,
            offset=offset, total=total, intro=number == 1,
            outro=number == len(spans),
        )  # fmt: skip
        parts.append({**part, "offset": offset})
        offset += part["duration"]
    folder = work_dir(ctx.workspace) / quality.folder / highlight["id"]
    folder.mkdir(parents=True, exist_ok=True)
    listing = folder / "parts.txt"
    # File paths contain only worker-controlled recording/highlight IDs and slugs.
    listing.write_text(
        "".join(f"file '{_resolve(ctx, p['path'])}'\n" for p in parts), encoding="utf-8"
    )
    audio = splice_graph(
        "[1:a]",
        [(p["start"], p["end"]) for p in parts],
        outro=parts[-1]["outro"],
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
        audio,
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
        "outro": parts[-1]["outro"],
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
    from studio_worker.jobs.reel_timeline import apply_timeline

    candidates = read_manifest(ctx.workspace, "highlights.validated.json")["highlights"]
    conn = connect(ctx.settings.database_path)
    try:
        chosen_ids = selected_ids(conn, ctx.claim.recording_id)
        effective = {h["id"]: apply_timeline(conn, ctx.claim.recording_id, h) for h in candidates}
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
    decision_path = work_dir(ctx.workspace) / "edit_decisions.json"
    decisions = json.loads(decision_path.read_text())["decisions"] if decision_path.exists() else []
    protected = [
        (d["start"], d["end"])
        for d in decisions
        if (d["type"] == "keep" and d["status"] == "approved")
        or (d["source"] == "auto" and d["status"] == "rejected")
    ]
    effective = {
        h["id"]: clean_highlight(effective[h["id"]], transcript, protected) for h in chosen
    }
    conn = connect(ctx.settings.database_path)
    try:
        edits = {
            hid: caption_override(conn, ctx.claim.recording_id, h) for hid, h in effective.items()
        }
    finally:
        conn.close()
    clean = _resolve(ctx, read_manifest(ctx.workspace, "audio.json")["path"])
    _, recording = recording_profile(ctx)
    talk = talk_of(recording)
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
            ctx,
            effective[highlight["id"]],
            sources,
            transcript,
            clean,
            talk,
            quality,
            edits.get(highlight["id"]),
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
                store_caption_track(
                    conn, ctx.claim.recording_id, effective[highlight["id"]], result["caption_cues"]
                )
            store_candidates(
                conn,
                ctx.claim.recording_id,
                chosen,
                {r["id"]: r["key"] for r in results},
                playback_ranges={
                    r["id"]: [
                        {"start": p["start"], "end": p["end"]} for p in r.get("segments", [r])
                    ]
                    for r in results
                },
            )
        finally:
            conn.close()


def previews(ctx: StageContext, services: StageServices) -> None:
    _run(ctx, services, PREVIEW, only_selected=False)


def reels(ctx: StageContext, services: StageServices) -> None:
    _run(ctx, services, FULL, only_selected=True)
