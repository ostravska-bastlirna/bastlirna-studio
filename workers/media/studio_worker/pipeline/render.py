"""Stage render: approved edit → final 1080p MP4 without DaVinci Resolve.

Video is rendered one kept segment at a time (bounded memory, measurable progress,
identical encoder settings), then joined without re-encoding. Audio is cut from the
clean main audio in one pass at the same frame-quantized instants, then muxed. Camera
and screen frames are taken at `source_time = (main_time - offset) / scale`, so both
offset and clock drift are honored inside every segment.

Requires FFmpeg 7 or newer (`-/filter_complex` reads the filter graph from a file).
"""

from __future__ import annotations

import json
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from studio_worker.jobs.queue import Progress
from studio_worker.pipeline.composition import (
    BACKGROUND,
    FRAME_COLOR,
    HEIGHT,
    WIDTH,
    Box,
    box,
    load_layout,
)
from studio_worker.pipeline.editorial import load_chapters
from studio_worker.pipeline.inputs import _relative, _resolve
from studio_worker.pipeline.media import duration_of, ffmpeg, probe, stream
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import (
    FPS,
    Segment,
    build_segments,
    keep_ranges,
    map_chapters,
    quantize,
    validate_decisions,
)
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_json, write_manifest
from studio_worker.runtime.stages import StageContext, StageError

VIDEO_CODEC = (
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-r", str(FPS), "-g", str(FPS * 2), "-bf", "2", "-video_track_timescale", "15360",
)  # fmt: skip
TRUSTED = ("high", "low", "manual")


@dataclass(frozen=True)
class Alignment:
    path: Path
    duration: float
    offset: float
    scale: float


def _alignment(ctx: StageContext, probe_data: dict[str, Any], role: str) -> Alignment | None:
    info = probe_data["sources"].get(role)
    if info is None:
        return None
    path = _resolve(ctx, info["path"])
    if probe_data["profile"] == "single_video":
        return Alignment(path=path, duration=info["duration"], offset=0.0, scale=1.0)
    overrides_path = work_dir(ctx.workspace) / "sync_overrides.json"
    overrides = json.loads(overrides_path.read_text()) if overrides_path.exists() else {}
    entry = overrides.get(role) or read_manifest(ctx.workspace, "sync.json")["sources"].get(role)
    confidence = (entry or {}).get("confidence", "manual" if role in overrides else "none")
    if entry is None or entry.get("offset") is None or confidence not in TRUSTED:
        raise StageError(
            "sync_unconfirmed",
            f"{role} is not synchronized; confirm its offset in review or remove the {role} input",
            retryable=False,
        )
    return Alignment(
        path=path,
        duration=info["duration"],
        offset=float(entry["offset"]),
        scale=float(entry.get("scale") or 1.0),
    )


def _window(segment: Segment, source: Alignment) -> tuple[float, float, float] | None:
    """(seek in source, length in source, lead in main time before the source starts)."""
    start = (segment.main_start - source.offset) / source.scale
    lead = 0.0
    if start < 0:
        lead = -start * source.scale
        start = 0.0
    if start >= source.duration or lead >= segment.duration:
        return None
    length = min(segment.duration / source.scale + 0.2, source.duration - start)
    return start, length, lead


def _fit(width: int, height: int) -> str:
    """Scale into a box keeping the aspect ratio; pad with the background color."""
    return (
        f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
        f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color={BACKGROUND}"
    )


@dataclass(frozen=True)
class Overlay:
    """A still image shown from `start` to `end` seconds of a segment."""

    input_index: int
    box: Box
    start: float
    end: float


def _segment_graph(
    windows: list[tuple[int, str, float, float]],
    duration: float,
    layout: dict[str, Any],
    overlays: Sequence[Overlay] = (),
) -> str:
    """Filter graph: background, optional framed screen, camera, then branding overlays."""
    parts = [f"color=c={BACKGROUND}:s={WIDTH}x{HEIGHT}:r={FPS}:d={duration:.6f}[bg0]"]
    layer = "bg0"
    screen_box = box(layout, "screen")
    camera_box = box(layout, "camera") or (0, 0, WIDTH, HEIGHT)
    screen_present = screen_box is not None and any(role == "screen" for _, role, _, _ in windows)
    if screen_present and screen_box is not None:
        x, y, w, h = screen_box
        cx, cy, cw, ch = camera_box
        parts.append(
            f"[{layer}]drawbox=x={x - 1}:y={y - 1}:w={w + 2}:h={h + 2}:color={FRAME_COLOR}:t=1,"
            f"drawbox=x={cx - 1}:y={cy - 1}:w={cw + 2}:h={ch + 2}:color={FRAME_COLOR}:t=1[bg1]"
        )
        layer = "bg1"
    for index, role, scale, lead in windows:
        # After an accurate input seek, timestamps already start at the seek point; the first
        # frame may sit a few ms later. Subtracting STARTPTS would shift the whole segment
        # earlier by up to one frame, so only the drift scale is applied.
        timing = f"setpts=PTS*{scale:.9f},fps={FPS}"
        if role == "screen" and screen_box is not None:
            x, y, w, h = screen_box
            fit = _fit(w, h)
        elif screen_present:
            x, y, w, h = camera_box
            fit = f"crop='min(iw,ih)':'min(iw,ih)',scale={w}:{h}"
        else:
            x, y = 0, 0
            fit = _fit(WIDTH, HEIGHT)
        parts.append(f"[{index}:v]{timing},{fit},setpts=PTS+{lead:.6f}/TB[v{index}]")
        parts.append(f"[{layer}][v{index}]overlay=x={x}:y={y}:eof_action=pass[l{index}]")
        layer = f"l{index}"
    for number, overlay in enumerate(overlays):
        x, y, _, _ = overlay.box
        parts.append(
            f"[{layer}][{overlay.input_index}:v]overlay=x={x}:y={y}"
            f":enable='between(t,{overlay.start:.6f},{overlay.end:.6f})'[o{number}]"
        )
        layer = f"o{number}"
    parts.append(f"[{layer}]format=yuv420p[out]")
    return ";\n".join(parts) + "\n"


@dataclass(frozen=True)
class LowerThird:
    image: Path
    box: Box
    start: float  # video time
    end: float


def _render_segment(
    ctx: StageContext,
    number: int,
    segment: Segment,
    sources: list[tuple[str, Alignment]],
    folder: Path,
    layout: dict[str, Any],
    lower_third: LowerThird | None = None,
) -> Path:
    inputs: list[str] = []
    windows: list[tuple[int, str, float, float]] = []
    for role, source in sources:
        window = _window(segment, source)
        if window is None:
            continue
        start, length, lead = window
        inputs += ["-ss", f"{start:.6f}", "-t", f"{length:.6f}", "-i", str(source.path)]
        windows.append((len(windows), role, source.scale, lead))
    overlays: list[Overlay] = []
    if lower_third is not None:
        start = max(0.0, lower_third.start - segment.video_start)
        end = min(segment.duration, lower_third.end - segment.video_start)
        if end > start:
            inputs += ["-i", str(lower_third.image)]
            overlays.append(Overlay(len(windows), lower_third.box, start, end))
    graph = folder / f"segment-{number:04d}.graph"
    graph.write_text(_segment_graph(windows, segment.duration, layout, overlays), encoding="utf-8")
    output = folder / f"segment-{number:04d}.mp4"
    frames = round(segment.duration * FPS)
    ffmpeg(
        ctx, *inputs, "-/filter_complex", str(graph), "-map", "[out]", "-an",
        "-frames:v", str(frames), *VIDEO_CODEC, str(output), log_name=f"render-{number:04d}",
    )  # fmt: skip
    return output


def _normalize_clip(ctx: StageContext, source: Path, output: Path) -> float:
    data = probe(ctx, source, output.with_suffix(".probe.json"))
    frames = round(duration_of(data) * FPS)
    if frames <= 0 or stream(data, "video") is None:
        raise StageError(
            "invalid_branding", f"{source.name} is not a usable video", retryable=False
        )
    fit = (
        f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=decrease,"
        f"pad={WIDTH}:{HEIGHT}:(ow-iw)/2:(oh-ih)/2:color={BACKGROUND},fps={FPS},format=yuv420p"
    )
    ffmpeg(ctx, "-i", str(source), "-vf", fit, "-an", "-frames:v", str(frames), *VIDEO_CODEC,
           str(output), log_name=f"normalize-{source.stem}")  # fmt: skip
    return frames / FPS


def _render_audio(
    ctx: StageContext,
    clean: Path,
    segments: list[Segment],
    intro: float,
    outro: float,
    folder: Path,
) -> Path:
    lines = [f"[0:a]asplit={len(segments)}" + "".join(f"[a{i}]" for i in range(len(segments)))]
    labels: list[str] = []
    if intro > 0:
        lines.append(f"anullsrc=r=48000:cl=mono,atrim=duration={intro:.6f}[pre]")
        labels.append("[pre]")
    for i, segment in enumerate(segments):
        lines.append(
            f"[a{i}]atrim=start={segment.main_start:.6f}:end={segment.main_end:.6f},asetpts=PTS-STARTPTS[s{i}]"
        )
        labels.append(f"[s{i}]")
    if outro > 0:
        lines.append(f"anullsrc=r=48000:cl=mono,atrim=duration={outro:.6f}[post]")
        labels.append("[post]")
    lines.append(
        "".join(labels)
        + f"concat=n={len(labels)}:v=0:a=1,aformat=sample_rates=48000:channel_layouts=stereo[out]"
    )
    graph = folder / "audio.graph"
    graph.write_text(";\n".join(lines) + "\n", encoding="utf-8")
    output = folder / "audio.wav"
    ffmpeg(ctx, "-i", str(clean), "-/filter_complex", str(graph), "-map", "[out]",
           "-c:a", "pcm_s16le", str(output), log_name="render-audio", threads=1)  # fmt: skip
    return output


def _chapters_metadata(chapters: list[dict[str, Any]], duration: float, path: Path) -> None:
    lines = [";FFMETADATA1"]
    for index, chapter in enumerate(chapters):
        end = chapters[index + 1]["video_start"] if index + 1 < len(chapters) else duration
        title = chapter["title"].replace("\\", "\\\\").replace("=", "\\=").replace(";", "\\;")
        title = title.replace("#", "\\#").replace("\n", " ")
        lines += ["[CHAPTER]", "TIMEBASE=1/1000", f"START={round(chapter['video_start'] * 1000)}",
                  f"END={round(end * 1000)}", f"title={title}"]  # fmt: skip
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def render(ctx: StageContext, _services: StageServices) -> None:
    probe_data = read_manifest(ctx.workspace, "probe.json")
    audio_manifest = read_manifest(ctx.workspace, "audio.json")
    clean = _resolve(ctx, audio_manifest["path"])
    work = work_dir(ctx.workspace)
    main_duration = duration_of(probe(ctx, clean, work / "probe-clean.json"))

    decisions_path = work / "edit_decisions.json"
    decisions = (
        validate_decisions(json.loads(decisions_path.read_text()), main_duration)
        if decisions_path.exists()
        else []
    )
    kept = keep_ranges(decisions, main_duration)

    camera_role = "video" if probe_data["profile"] == "single_video" else "camera"
    sources: list[tuple[str, Alignment]] = []
    for role in ("screen", camera_role):
        aligned = _alignment(ctx, probe_data, role)
        if aligned is not None:
            sources.append((role, aligned))

    folder = work / "render"
    folder.mkdir(exist_ok=True)
    for stale in folder.glob("*"):
        stale.unlink()
    brand = ctx.workspace / "work" / "brand"
    clips: dict[str, tuple[Path, float]] = {}
    for name in ("intro", "outro"):
        source = brand / f"{name}.mp4"
        if source.exists():
            normalized = folder / f"{name}.mp4"
            clips[name] = (normalized, _normalize_clip(ctx, source, normalized))
    intro = clips["intro"][1] if "intro" in clips else 0.0
    outro = clips["outro"][1] if "outro" in clips else 0.0

    layout = load_layout(ctx.workspace, [role for role, _ in sources])
    lower_third = None
    lower_third_image = brand / "lower_third.png"
    if lower_third_image.exists() and layout.get("lower_third"):
        spec = layout["lower_third"]
        x, y, w, h = (int(value) for value in spec["box"])
        lower_third = LowerThird(
            lower_third_image, (x, y, w, h), intro, intro + float(spec["seconds"])
        )

    segments = build_segments(kept, intro)
    pieces: list[Path] = [clips["intro"][0]] if "intro" in clips else []
    for number, segment in enumerate(segments, start=1):
        ctx.check_cancelled()
        pieces.append(_render_segment(ctx, number, segment, sources, folder, layout, lower_third))
        ctx.report_progress(Progress(completed=number, total=len(segments) + 2, unit="items"))
    if "outro" in clips:
        pieces.append(clips["outro"][0])

    listing = folder / "video.txt"
    listing.write_text("".join(f"file '{piece.name}'\n" for piece in pieces), encoding="utf-8")
    video = folder / "video.mp4"
    ffmpeg(
        ctx,
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        str(listing),
        "-c",
        "copy",
        str(video),
        log_name="render-concat",
    )
    audio_file = _render_audio(ctx, clean, segments, intro, outro, folder)

    duration = quantize(intro + sum(s.duration for s in segments) + outro)
    chapters = map_chapters(load_chapters(ctx.workspace, main_duration), segments)
    metadata = folder / "chapters.ffmeta"
    _chapters_metadata(chapters, duration, metadata)

    output_dir = ctx.workspace / "output"
    output_dir.mkdir(exist_ok=True)
    output = output_dir / "lecture.mp4"
    ffmpeg(
        ctx, "-i", str(video), "-i", str(audio_file), "-i", str(metadata),
        "-map", "0:v", "-map", "1:a", "-map_metadata", "2", "-map_chapters", "2",
        "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", f"{duration:.6f}",
        "-movflags", "+faststart", str(output), log_name="render-mux",
    )  # fmt: skip
    ctx.report_progress(
        Progress(completed=len(segments) + 1, total=len(segments) + 2, unit="items")
    )
    check = validate_output(ctx, output, duration, len(chapters))
    write_manifest(ctx.workspace, "render.json", {
        "output": _relative(ctx, output),
        "duration": duration,
        "layout": layout["layout"],
        "lower_third": lower_third is not None,
        "intro_duration": intro,
        "outro_duration": outro,
        "segments": [
            {
                "main_start": s.main_start,
                "main_end": s.main_end,
                "video_start": round(s.video_start, 6),
            }
            for s in segments
        ],
        "chapters": chapters,
        "check": check,
    })  # fmt: skip
    write_json(folder / "done.json", {"pieces": [p.name for p in pieces]})


def validate_output(
    ctx: StageContext, output: Path, expected: float, chapters: int
) -> dict[str, Any]:
    """The MP4 must be playable 1080p30 H.264 + AAC with the expected length and chapters."""
    data = probe(ctx, output, output.with_suffix(".probe.json"))
    video, audio = stream(data, "video"), stream(data, "audio")
    problems: list[str] = []
    if video is None or video.get("codec_name") != "h264":
        problems.append("video is not H.264")
    elif (video.get("width"), video.get("height")) != (WIDTH, HEIGHT):
        problems.append("video is not 1920x1080")
    elif video.get("r_frame_rate") != f"{FPS}/1":
        problems.append(f"frame rate {video.get('r_frame_rate')} is not {FPS}")
    elif (
        video.get("nb_frames")
        and abs(int(video["nb_frames"]) / FPS - float(video.get("duration", 0))) > 1 / FPS
    ):
        # The average rate may differ by a few ticks when the last frame is cut short;
        # a constant 30 fps stream still has one frame per 1/30 s of its length.
        problems.append("frame count does not match the length")
    if (
        audio is None
        or audio.get("codec_name") != "aac"
        or int(audio.get("sample_rate", 0)) != 48000
    ):
        problems.append("audio is not AAC 48 kHz")
    duration = duration_of(data)
    if abs(duration - expected) > 1 / FPS + 0.05:
        problems.append(f"duration {duration:.3f} s differs from expected {expected:.3f} s")
    video_duration = float(video.get("duration", 0)) if video else 0.0
    audio_duration = float(audio.get("duration", 0)) if audio else 0.0
    if abs(video_duration - audio_duration) > 1 / FPS + 0.05:
        problems.append("audio and video lengths differ")
    if len(data.get("chapters", [])) != chapters:
        problems.append("chapters are missing")
    if problems:
        raise StageError("render_invalid", "; ".join(problems), retryable=False)
    return {"duration": round(duration, 3), "video_duration": round(video_duration, 3),
            "audio_duration": round(audio_duration, 3)}  # fmt: skip
