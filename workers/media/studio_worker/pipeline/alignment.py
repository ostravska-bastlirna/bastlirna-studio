"""Stages audio and sync.

audio: main audio (microphone, or the single video's track) → denoise and two-pass
linear loudnorm (-14 LUFS, -1 dBTP). Filter latency is measured against the input and
compensated, so `audio_clean.wav` keeps the original time axis.

sync: offset and clock drift of camera and screen against the main audio with
    main_audio_time = offset + source_time * scale
Coarse lag from log-RMS envelopes (cheap even for long talks), refined in windows across
the overlap, then a linear fit with outlier rejection. Every source gets a confidence:
high, low or none. Low or none sends automatic-mode recordings to review.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np

from studio_worker.pipeline.inputs import _relative, _resolve
from studio_worker.pipeline.media import (
    ANALYSIS_RATE,
    ENVELOPE_RATE,
    Signal,
    best_lag,
    decode_audio,
    envelope,
    ffmpeg,
)
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_manifest
from studio_worker.runtime.stages import StageContext, StageError

TARGET_LUFS = -14.0
TARGET = f"I={TARGET_LUFS:g}:TP=-1:LRA=11"
LIMIT_LINEAR = 0.794  # -2 dBFS
DENOISE = "afftdn=nf=-25"
MAX_COMPENSATION = 0.5  # seconds; anything larger means the measurement failed
FRAME = 1 / 30
# A window counts when its peak clearly beats every other candidate lag. Normalized
# correlation is not used for this: clock drift inside a window lowers it a lot.
MIN_WINDOW_CLARITY = 2.0


def _loudnorm_json(log_path: Path) -> dict[str, Any]:
    text = log_path.read_text(encoding="utf-8", errors="replace")
    start, end = text.rfind("{"), text.rfind("}")
    if start == -1 or end < start:
        raise StageError("loudnorm_failed", "loudnorm did not report measurements", retryable=True)
    data: dict[str, Any] = json.loads(text[start : end + 1])
    return data


def audio(ctx: StageContext, _services: StageServices) -> None:
    probe = read_manifest(ctx.workspace, "probe.json")
    role = "video" if probe["profile"] == "single_video" else "microphone"
    source = _resolve(ctx, probe["sources"][role]["path"])
    work = work_dir(ctx.workspace)

    raw = work / "main-raw.wav"
    ffmpeg(ctx, "-i", str(source), "-map", "0:a:0", "-ac", "1", "-ar", "48000",
           "-c:a", "pcm_s16le", str(raw), log_name="audio-extract")  # fmt: skip
    # 1) measure, 2) gain towards the target and limit peaks at -2 dBFS, 3) linear loudnorm.
    # Without the limiter, linear loudnorm cannot reach -14 LUFS when peaks are high.
    first = _loudnorm_json(
        ffmpeg(
            ctx, "-i", str(raw), "-af", f"{DENOISE},loudnorm={TARGET}:print_format=json",
            "-f", "null", "-", log_name="audio-measure",
        ).log_path
    )  # fmt: skip
    gain_db = max(-20.0, min(30.0, TARGET_LUFS - float(first["input_i"])))
    shaping = f"{DENOISE},volume={gain_db:.2f}dB,alimiter=limit={LIMIT_LINEAR}:level=false"
    measured = _loudnorm_json(
        ffmpeg(
            ctx, "-i", str(raw), "-af", f"{shaping},loudnorm={TARGET}:print_format=json",
            "-f", "null", "-", log_name="audio-measure-limited",
        ).log_path
    )  # fmt: skip
    unaligned = work / "main-unaligned.wav"
    second_pass = (
        f"{shaping},loudnorm={TARGET}:measured_I={measured['input_i']}"
        f":measured_TP={measured['input_tp']}:measured_LRA={measured['input_lra']}"
        f":measured_thresh={measured['input_thresh']}:offset={measured['target_offset']}"
        ":linear=true:print_format=json,aresample=48000"
    )
    applied = _loudnorm_json(
        ffmpeg(
            ctx, "-i", str(raw), "-af", second_pass, "-ac", "1", "-c:a", "pcm_s16le",
            str(unaligned), log_name="audio-normalize",
        ).log_path
    )  # fmt: skip

    lag = _filter_lag(ctx, raw, unaligned)
    clean = work / "audio_clean.wav"
    if lag > 0.0005:
        shift = ["-af", f"atrim=start={lag:.6f},asetpts=PTS-STARTPTS"]
    elif lag < -0.0005:
        shift = ["-af", f"adelay={-lag * 1000:.3f}:all=1"]
    else:
        shift = []
    ffmpeg(
        ctx, "-i", str(unaligned), *shift, "-c:a", "pcm_s16le", str(clean), log_name="audio-align"
    )
    residual = _filter_lag(ctx, raw, clean)
    if abs(residual) > 0.001:
        raise StageError(
            "audio_misaligned", f"clean audio is {residual * 1000:.1f} ms off", retryable=False
        )
    unaligned.unlink(missing_ok=True)
    write_manifest(ctx.workspace, "audio.json", {
        "source_role": role,
        "path": _relative(ctx, clean),
        "input_lufs": float(first["input_i"]),
        "gain_db": round(gain_db, 2),
        "output_lufs": float(applied["output_i"]),
        "normalization_type": applied.get("normalization_type"),
        "compensation_ms": round(lag * 1000, 3),
        "residual_ms": round(residual * 1000, 3),
    })  # fmt: skip


def _filter_lag(ctx: StageContext, original: Path, processed: Path) -> float:
    """Delay of `processed` relative to `original`, measured on the first minute."""
    work = work_dir(ctx.workspace)
    a = decode_audio(ctx, original, work / "lag-a.f32", duration=60)
    b = decode_audio(ctx, processed, work / "lag-b.f32", duration=60)
    match = best_lag(b, a[: len(a) - ANALYSIS_RATE], ANALYSIS_RATE, min_lag=-MAX_COMPENSATION)
    if abs(match.lag) > MAX_COMPENSATION or match.score < 0.5:
        raise StageError("audio_misaligned", "filter delay could not be measured", retryable=False)
    return match.lag


def _windows(duration: float) -> tuple[float, list[float]]:
    width = min(30.0, max(4.0, duration / 8))
    usable = duration - 2.0 - width
    count = max(1, min(7, math.floor(usable / width) + 1)) if usable > 0 else 1
    if count == 1:
        return width, [max(0.0, (duration - width) / 2)]
    step = usable / (count - 1)
    return width, [1.0 + i * step for i in range(count)]


def _measure(
    main: Signal, source: Signal, starts: list[float], width: float, offset: float, scale: float
) -> list[tuple[float, float, float]]:
    """Main-audio position of each window start, with the window resampled by `scale`.

    Resampling removes the drift inside a window, which would otherwise smear the
    correlation peak (1000 ppm over 4 s is already 32 samples at 8 kHz).
    """
    rate = ANALYSIS_RATE
    points: list[tuple[float, float, float]] = []
    count = int(width * rate)
    for start in starts:
        # piece[k] = source at source time `start + k / (rate * scale)` (main-time spacing)
        positions = start * rate + np.arange(count) / scale
        if positions[-1] >= len(source) - 1:
            continue
        piece = np.interp(positions, np.arange(len(source)), source).astype(np.float32)
        expected = offset + scale * start
        segment_start = max(0.0, expected - 0.5)
        a = int(segment_start * rate)
        reference = main[a : a + count + rate]
        if len(reference) < len(piece):
            continue
        match = best_lag(reference, piece, rate)
        points.append((start, segment_start + match.lag, match.clarity))
    return points


def _fit(points: list[tuple[float, float, float]]) -> tuple[float, float, int, float] | None:
    good = [(s, m) for s, m, clarity in points if clarity >= MIN_WINDOW_CLARITY]
    if len(good) < 2:
        return None
    xs = np.array([s for s, _ in good])
    ys = np.array([m for _, m in good])
    scale, offset = np.polyfit(xs, ys, 1)
    residuals = ys - (offset + scale * xs)
    keep = np.abs(residuals - np.median(residuals)) <= FRAME
    if keep.sum() >= 2 and not keep.all():
        scale, offset = np.polyfit(xs[keep], ys[keep], 1)
        residuals = ys[keep] - (offset + scale * xs[keep])
    used = int(keep.sum()) if keep.sum() >= 2 else len(good)
    return float(offset), float(scale), used, float(np.max(np.abs(residuals)))


def _sync_source(main: Signal, main_env: Signal, source: Signal) -> dict[str, Any]:
    duration = len(source) / ANALYSIS_RATE
    coarse = best_lag(main_env, envelope(source), ENVELOPE_RATE, min_lag=-duration)
    width, starts = _windows(duration)
    result: dict[str, Any] = {
        "method": "audio",
        "coarse_offset": round(coarse.lag, 4),
        "coarse_score": round(coarse.score, 3),
        "windows_total": len(starts),
    }
    # Pass 1 assumes no drift; pass 2 repeats the windows with the drift from pass 1.
    fit = _fit(_measure(main, source, starts, width, coarse.lag, 1.0))
    if fit is not None:
        fit = _fit(_measure(main, source, starts, width, fit[0], fit[1])) or fit
    if fit is None:
        return {
            **result,
            "offset": None,
            "scale": None,
            "drift_ppm": None,
            "confidence": "none",
            "windows_used": 0,
            "residual_ms_max": None,
        }
    offset, scale, used, worst = fit
    confidence = "high" if used >= 3 and worst <= FRAME / 2 else "low"
    return {
        **result,
        "offset": round(offset, 5),
        "scale": round(scale, 8),
        "drift_ppm": round((scale - 1) * 1e6, 1),
        "confidence": confidence,
        "windows_used": used,
        "residual_ms_max": round(worst * 1000, 2),
    }


def sync(ctx: StageContext, _services: StageServices) -> None:
    probe = read_manifest(ctx.workspace, "probe.json")
    audio_manifest = read_manifest(ctx.workspace, "audio.json")
    work = work_dir(ctx.workspace)
    main = decode_audio(ctx, _resolve(ctx, audio_manifest["path"]), work / "sync-main.f32")
    main_env = envelope(main)
    results: dict[str, Any] = {}
    for role in ("camera", "screen"):
        info = probe["sources"].get(role)
        if info is None:
            continue
        ctx.check_cancelled()
        if not info["has_audio"]:
            # Visual sync (slides seen by the camera) is not implemented yet.
            results[role] = {"method": "none", "offset": None, "scale": None, "drift_ppm": None,
                             "confidence": "none", "reason": "no audio track"}  # fmt: skip
            continue
        source = decode_audio(ctx, _resolve(ctx, info["path"]), work / f"sync-{role}.f32")
        results[role] = _sync_source(main, main_env, source)
    for name in work.glob("sync-*.f32"):
        name.unlink()
    write_manifest(ctx.workspace, "sync.json", {
        "convention": "main_audio_time = offset + source_time * scale",
        "sources": results,
    })  # fmt: skip
