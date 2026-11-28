"""Stage metadata: subtitles, plain transcript and YouTube-compatible chapters.

Generating YouTube-compatible metadata never uploads anything. Times follow the final
video when a render exists (cuts and intro included), otherwise the main audio.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from studio_worker.pipeline.editorial import load_chapters
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import Segment, map_chapters
from studio_worker.pipeline.workdir import work_dir, write_manifest
from studio_worker.runtime.stages import StageContext

MAX_CUE_CHARS = 84  # two lines of ~42 characters
MAX_CUE_SECONDS = 7.0
YOUTUBE_MIN_CHAPTERS = 3
YOUTUBE_MIN_CHAPTER_SECONDS = 10


def _clock(seconds: float, *, separator: str) -> str:
    millis = round(seconds * 1000)
    hours, rest = divmod(millis, 3_600_000)
    minutes, rest = divmod(rest, 60_000)
    secs, ms = divmod(rest, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}{separator}{ms:03d}"


def _youtube_time(seconds: float) -> str:
    total = int(seconds)
    hours, rest = divmod(total, 3600)
    minutes, secs = divmod(rest, 60)
    return f"{hours}:{minutes:02d}:{secs:02d}" if hours else f"{minutes}:{secs:02d}"


def _segments(work: Path) -> list[Segment] | None:
    path = work / "render.json"
    if not path.exists():
        return None
    data = json.loads(path.read_text(encoding="utf-8"))
    return [Segment(s["main_start"], s["main_end"], s["video_start"]) for s in data["segments"]]


def _to_video(
    start: float, end: float, segments: list[Segment] | None
) -> tuple[float, float] | None:
    """Map a main-audio range into the video; None when it falls entirely into a cut."""
    if segments is None:
        return start, end
    for segment in segments:
        if start < segment.main_end and end > segment.main_start:
            a = max(start, segment.main_start)
            b = min(end, segment.main_end)
            return (
                segment.video_start + a - segment.main_start,
                segment.video_start + b - segment.main_start,
            )
    return None


def build_cues(
    transcript: dict[str, Any], segments: list[Segment] | None
) -> list[tuple[float, float, str]]:
    words = [w for s in transcript["segments"] for w in s["words"]]
    cues: list[tuple[float, float, str]] = []
    for sentence in transcript["sentences"]:
        chunk: list[dict[str, Any]] = []
        for word in words[sentence["firstWord"] : sentence["lastWord"] + 1]:
            text = " ".join(w["text"] for w in [*chunk, word])
            if chunk and (
                len(text) > MAX_CUE_CHARS or word["end"] - chunk[0]["start"] > MAX_CUE_SECONDS
            ):
                cues.append(
                    (chunk[0]["start"], chunk[-1]["end"], " ".join(w["text"] for w in chunk))
                )
                chunk = []
            chunk.append(word)
        if chunk:
            cues.append((chunk[0]["start"], chunk[-1]["end"], " ".join(w["text"] for w in chunk)))
    mapped = []
    for start, end, text in cues:
        target = _to_video(start, end, segments)
        if target is not None and target[1] > target[0]:
            mapped.append((target[0], target[1], text))
    return mapped


def youtube_issues(chapters: list[dict[str, Any]], duration: float | None) -> list[str]:
    issues: list[str] = []
    if not chapters:
        return ["no chapters"]
    if chapters[0]["video_start"] != 0:
        issues.append("the first chapter must start at 0:00")
    if len(chapters) < YOUTUBE_MIN_CHAPTERS:
        issues.append(f"YouTube needs at least {YOUTUBE_MIN_CHAPTERS} chapters")
    ends = [c["video_start"] for c in chapters[1:]] + ([duration] if duration else [])
    for chapter, end in zip(chapters, ends, strict=False):
        if end - chapter["video_start"] < YOUTUBE_MIN_CHAPTER_SECONDS:
            issues.append(
                f"chapter {chapter['title']!r} is shorter than {YOUTUBE_MIN_CHAPTER_SECONDS} s"
            )
    return issues


def metadata(ctx: StageContext, _services: StageServices) -> None:
    work = work_dir(ctx.workspace)
    transcript = json.loads((work / "transcript.json").read_text(encoding="utf-8"))
    language = transcript["language"]
    segments = _segments(work)
    output = ctx.workspace / "output"
    (output / "subtitles").mkdir(parents=True, exist_ok=True)
    (output / "transcript").mkdir(parents=True, exist_ok=True)
    (output / "metadata").mkdir(parents=True, exist_ok=True)

    cues = build_cues(transcript, segments)
    srt = "".join(
        f"{n}\n{_clock(a, separator=',')} --> {_clock(b, separator=',')}\n{text}\n\n"
        for n, (a, b, text) in enumerate(cues, start=1)
    )
    vtt = "WEBVTT\n\n" + "".join(
        f"{_clock(a, separator='.')} --> {_clock(b, separator='.')}\n{text}\n\n"
        for a, b, text in cues
    )
    (output / "subtitles" / f"lecture.{language}.srt").write_text(srt, encoding="utf-8")
    (output / "subtitles" / f"lecture.{language}.vtt").write_text(vtt, encoding="utf-8")
    plain = "\n".join(f"[{_youtube_time(s['start'])}] {s['text']}" for s in transcript["sentences"])
    (output / "transcript" / f"transcript.{language}.txt").write_text(
        plain + "\n", encoding="utf-8"
    )

    duration = None
    if (work / "render.json").exists():
        duration = float(json.loads((work / "render.json").read_text(encoding="utf-8"))["duration"])
    main_duration = transcript["segments"][-1]["end"] if transcript["segments"] else 0.0
    raw_chapters = load_chapters(ctx.workspace, max(main_duration, duration or 0) + 3600)
    chapters = (
        map_chapters(raw_chapters, segments)
        if segments is not None
        else [
            {"title": c["title"], "main_start": c["start"], "video_start": c["start"]}
            for c in raw_chapters
        ]
    )
    lines = "\n".join(f"{_youtube_time(c['video_start'])} {c['title']}" for c in chapters)
    (output / "metadata" / "chapters.txt").write_text(
        lines + "\n" if lines else "", encoding="utf-8"
    )
    issues = youtube_issues(chapters, duration)
    write_manifest(ctx.workspace, "metadata.json", {
        "version": 1,
        "timeline": "video" if segments is not None else "main_audio",
        "subtitle_cues": len(cues),
        "chapters": chapters,
        "youtube_chapters_valid": not issues,
        "youtube_issues": issues,
    })  # fmt: skip
