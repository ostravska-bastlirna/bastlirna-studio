"""Stage transcript: speech to words and sentences in the shared transcript contract."""

from __future__ import annotations

import json
import os
import re
import sys
from collections.abc import Sequence
from typing import Any

from pydantic import ValidationError

from studio_worker.contracts.transcript import Transcript
from studio_worker.pipeline.inputs import _resolve, recording_profile
from studio_worker.pipeline.media import ffmpeg
from studio_worker.pipeline.publish import publish
from studio_worker.pipeline.services import StageServices, TranscribeRequest
from studio_worker.pipeline.word_timing import repair_word_times
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_json
from studio_worker.runtime.stages import StageContext, StageError

SENTENCE_END = re.compile(r"[.!?…]$")
SENTENCE_GAP = 1.0  # seconds of silence that also ends a sentence
PROMPT_LIMIT = 400
WHISPER_RATE = 16_000


def faster_whisper_command(request: TranscribeRequest) -> Sequence[str]:
    """Production transcriber: the faster-whisper CLI in a child process."""
    argv = [
        sys.executable, "-m", "studio_worker.pipeline.transcribe_cli",
        "--audio", str(request.audio), "--output", str(request.output),
        "--language", request.language, "--threads", str(request.threads),
        "--model", os.environ.get("WHISPER_MODEL") or "large-v3-turbo",
    ]  # fmt: skip
    if request.prompt:
        argv += ["--prompt", request.prompt]
    if model_dir := os.environ.get("WHISPER_MODEL_DIR"):
        argv += ["--model-dir", model_dir]
    if os.environ.get("WHISPER_OFFLINE", "1") != "0":
        argv.append("--offline")
    return argv


def build_transcript(raw: dict[str, Any], language: str) -> dict[str, Any]:
    segments: list[dict[str, Any]] = []
    words: list[dict[str, Any]] = []
    raw_segments = list(raw.get("segments", []))
    for position, segment in enumerate(raw_segments):
        start, end = float(segment["start"]), float(segment["end"])
        if end <= start:
            continue
        following = raw_segments[position + 1 : position + 2]
        limit = max(end, float(following[0]["start"])) if following else end
        segment_words = []
        for word in segment.get("words", []):
            w_start = max(float(word["start"]), 0.0)
            w_end = max(float(word["end"]), w_start)
            item = {
                "text": str(word["text"]).strip()[:200],
                "start": round(w_start, 3),
                "end": round(w_end, 3),
                "probability": round(min(max(float(word["probability"]), 0.0), 1.0), 3),
            }
            if item["text"]:
                segment_words.append(item)
        segment_words = repair_word_times(segment_words, limit)
        segments.append(
            {
                "id": len(segments),
                "start": round(start, 3),
                "end": round(end, 3),
                "text": str(segment["text"]).strip()[:10_000],
                "words": segment_words,
            }
        )
        words.extend(segment_words)

    sentences: list[dict[str, Any]] = []
    first = 0
    for index, word in enumerate(words):
        last_word = index == len(words) - 1
        gap = not last_word and words[index + 1]["start"] - word["end"] > SENTENCE_GAP
        if SENTENCE_END.search(word["text"]) or gap or last_word:
            chunk = words[first : index + 1]
            if chunk[-1]["end"] > chunk[0]["start"]:
                sentences.append({
                    "id": f"S{len(sentences) + 1:04d}",
                    "start": chunk[0]["start"],
                    "end": chunk[-1]["end"],
                    "text": " ".join(w["text"] for w in chunk)[:10_000],
                    "firstWord": first,
                    "lastWord": index,
                })  # fmt: skip
            first = index + 1
    return {
        "version": 1,
        "model": str(raw.get("model") or "unknown")[:200],
        "language": language,
        "segments": segments,
        "sentences": sentences,
    }


def validate_transcript(data: dict[str, Any], audio_duration: float) -> None:
    """Contract plus the cross-field rules JSON Schema cannot express."""
    try:
        Transcript.model_validate(data)
    except ValidationError as error:
        raise StageError(
            "invalid_transcript",
            f"transcript violates the contract: {error.error_count()} errors",
            retryable=False,
        ) from error
    tolerance = 0.5
    word_count = sum(len(segment["words"]) for segment in data["segments"])
    for segment in data["segments"]:
        if segment["end"] <= segment["start"] or segment["end"] > audio_duration + tolerance:
            raise StageError(
                "invalid_transcript",
                f"segment {segment['id']} has an invalid time range",
                retryable=False,
            )
    previous_end = -1.0
    for sentence in data["sentences"]:
        if not 0 <= sentence["firstWord"] <= sentence["lastWord"] < word_count:
            raise StageError(
                "invalid_transcript", f"{sentence['id']} references missing words", retryable=False
            )
        if sentence["end"] <= sentence["start"] or sentence["start"] < previous_end - 0.001:
            raise StageError(
                "invalid_transcript", f"{sentence['id']} has an invalid time range", retryable=False
            )
        previous_end = sentence["end"]


def transcript(ctx: StageContext, services: StageServices) -> None:
    from studio_worker.pipeline.revision import restore, revision

    audio_manifest = read_manifest(ctx.workspace, "audio.json")
    probe = read_manifest(ctx.workspace, "probe.json")
    if revision(ctx) is not None:
        restore(ctx, services, "transcript", "transcript.json")
        restored = json.loads((work_dir(ctx.workspace) / "transcript.json").read_text())
        validate_transcript(
            restored, float(probe["sources"][audio_manifest["source_role"]]["duration"])
        )
        return
    _, recording = recording_profile(ctx)
    language = str(recording.get("language") or "cs")
    vocabulary = [str(term) for term in recording.get("vocabulary", [])]
    work = work_dir(ctx.workspace)
    raw_path = work / "transcript-raw.json"
    raw_path.unlink(missing_ok=True)
    # The model gets raw 16 kHz mono float32 decoded by FFmpeg (no media decoding inside it).
    samples = work / "whisper-16k.f32"
    ffmpeg(
        ctx,
        "-i", str(_resolve(ctx, audio_manifest["path"])),
        "-ac", "1", "-ar", str(WHISPER_RATE), "-f", "f32le", str(samples),
        log_name="whisper-input",
    )  # fmt: skip
    request = TranscribeRequest(
        audio=samples,
        output=raw_path,
        language=language,
        prompt=", ".join(vocabulary)[:PROMPT_LIMIT],
        threads=ctx.settings.whisper_threads,
    )
    ctx.run(services.transcriber(request), log_name="whisper", threads=ctx.settings.whisper_threads)
    if not raw_path.exists():
        raise StageError("transcriber_failed", "the transcriber wrote no output", retryable=True)
    samples.unlink(missing_ok=True)
    data = build_transcript(json.loads(raw_path.read_text(encoding="utf-8")), language)
    role = audio_manifest["source_role"]
    validate_transcript(data, float(probe["sources"][role]["duration"]))
    write_json(work / "transcript.json", data)
    # Published now so organizers can read and correct it during review.
    publish(
        ctx, services, work / "transcript.json", kind="transcript", area="outputs",
        segments=("transcript", "transcript.json"),
    )  # fmt: skip
