"""FFmpeg/FFprobe helpers and audio alignment math shared by the stages.

All tools run through `StageContext.run` (timeout, cancellation, bounded threads and
output). Audio for analysis is decoded to raw float files and memory-mapped, so even a
long talk never sits in memory twice.
"""

from __future__ import annotations

import json
import os
import shutil
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

from studio_worker.runtime.process import CommandResult
from studio_worker.runtime.stages import StageContext, StageError

ANALYSIS_RATE = 8000
ENVELOPE_RATE = 200  # 5 ms per envelope sample
Signal = NDArray[np.float32]


def tool(name: str) -> str:
    """Resolve ffmpeg/ffprobe; `FFMPEG_BIN`/`FFPROBE_BIN` override the PATH lookup."""
    override = os.environ.get(f"{name.upper()}_BIN")
    found = override or shutil.which(name)
    if not found:
        raise StageError("tool_missing", f"{name} is not installed", retryable=False)
    return found


def ffmpeg(
    ctx: StageContext, *args: str, log_name: str, threads: int | None = None
) -> CommandResult:
    count = str(threads or ctx.settings.ffmpeg_threads)
    # Codec -threads does not constrain filter pools. In particular, each automatic
    # scaler in a long PNG overlay chain otherwise uses the host CPU count, which
    # can exhaust the container's thread/PID budget before the first frame.
    return ctx.run(
        [tool("ffmpeg"), "-hide_banner", "-nostdin", "-nostats", "-y",
         "-filter_threads", count, "-filter_complex_threads", count,
         "-threads", count, *args],
        log_name=log_name,
        threads=threads,
    )  # fmt: skip


def probe(ctx: StageContext, path: Path, output: Path) -> dict[str, Any]:
    ctx.run(
        [tool("ffprobe"), "-v", "error", "-show_format", "-show_streams", "-show_chapters",
         "-of", "json",
         "-o", str(output), str(path)],
        log_name=f"probe-{path.stem}",
    )  # fmt: skip
    data: dict[str, Any] = json.loads(output.read_text(encoding="utf-8"))
    return data


def decode_audio(
    ctx: StageContext,
    source: Path,
    output: Path,
    *,
    start: float | None = None,
    duration: float | None = None,
    rate: int = ANALYSIS_RATE,
) -> Signal:
    """Mono float32 at `rate`, band-limited to the speech range, via a raw file."""
    args: list[str] = []
    if start is not None:
        args += ["-ss", f"{max(start, 0.0):.6f}"]
    args += ["-i", str(source)]
    if duration is not None:
        args += ["-t", f"{duration:.6f}"]
    args += [
        "-map", "0:a:0", "-ac", "1", "-ar", str(rate),
        "-af", "highpass=f=200,lowpass=f=3800", "-f", "f32le", str(output),
    ]  # fmt: skip
    ffmpeg(ctx, *args, log_name=f"decode-{output.stem}", threads=1)
    signal: Signal = np.fromfile(output, dtype=np.float32)
    return signal


def envelope(
    signal: Signal, rate: int = ANALYSIS_RATE, envelope_rate: int = ENVELOPE_RATE
) -> Signal:
    """Log-compressed RMS envelope; robust for coarse alignment of long recordings."""
    step = rate // envelope_rate
    usable = len(signal) - len(signal) % step
    if usable <= 0:
        return np.zeros(0, dtype=np.float32)
    frames = signal[:usable].reshape(-1, step)
    rms = np.sqrt(np.mean(frames.astype(np.float64) ** 2, axis=1))
    env = np.log1p(rms * 1000.0)
    result: Signal = (env - env.mean()).astype(np.float32)
    return result


@dataclass(frozen=True)
class Match:
    lag: float  # seconds; positive: `other` starts later inside `reference`
    score: float  # normalized correlation at the peak, -1..1 (drops with drift and reverb)
    clarity: float = 0.0  # peak / strongest competing peak more than 20 ms away


def best_lag(reference: Signal, other: Signal, rate: int, *, min_lag: float | None = None) -> Match:
    """Cross-correlate via FFT; sub-sample peak by parabolic interpolation.

    With `min_lag=None` only non-negative lags are searched (other inside reference);
    otherwise lags from `min_lag` seconds are allowed (other may start before reference).
    """
    if len(reference) == 0 or len(other) == 0:
        return Match(lag=0.0, score=0.0)
    size = 1 << int(np.ceil(np.log2(len(reference) + len(other))))
    ref = reference.astype(np.float64) - reference.mean()
    oth = other.astype(np.float64) - other.mean()
    corr = np.fft.irfft(np.fft.rfft(ref, size) * np.conj(np.fft.rfft(oth, size)), size)
    lags = np.arange(size)
    lags[lags > size // 2] -= size
    low = 0 if min_lag is None else int(np.floor(min_lag * rate))
    valid = (lags >= low) & (lags <= len(reference) - 1)
    if not valid.any():
        return Match(lag=0.0, score=0.0)
    candidates = np.where(valid)[0]
    index = int(candidates[np.argmax(corr[candidates])])
    peak = float(corr[index])
    shift = 0.0
    if 0 < index < size - 1:
        left, right = float(corr[index - 1]), float(corr[index + 1])
        denominator = left - 2 * peak + right
        if denominator != 0:
            shift = 0.5 * (left - right) / denominator
    lag_samples = int(lags[index]) + shift
    overlap = _overlap_energy(ref, oth, int(lags[index]))
    score = peak / overlap if overlap > 0 else 0.0
    guard = max(1, int(0.02 * rate))
    competitors = candidates[np.abs(lags[candidates] - lags[index]) > guard]
    rival = float(np.max(np.abs(corr[competitors]))) if len(competitors) else 0.0
    clarity = peak / rival if rival > 0 else float("inf")
    return Match(
        lag=lag_samples / rate,
        score=float(np.clip(score, -1.0, 1.0)),
        clarity=min(float(clarity), 1000.0),
    )


def _overlap_energy(ref: NDArray[np.float64], oth: NDArray[np.float64], lag: int) -> float:
    if lag >= 0:
        a, b = ref[lag : lag + len(oth)], oth[: max(0, len(ref) - lag)]
    else:
        a, b = ref[: len(oth) + lag], oth[-lag : -lag + len(ref)]
    count = min(len(a), len(b))
    if count == 0:
        return 0.0
    return float(np.sqrt(np.dot(a[:count], a[:count]) * np.dot(b[:count], b[:count])))


def stream(probe_data: dict[str, Any], kind: str) -> dict[str, Any] | None:
    for item in probe_data.get("streams", []):
        if item.get("codec_type") == kind:
            found: dict[str, Any] = item
            return found
    return None


def duration_of(probe_data: dict[str, Any]) -> float:
    try:
        return float(probe_data["format"]["duration"])
    except (KeyError, TypeError, ValueError) as error:
        raise StageError("invalid_input", "media duration is unknown", retryable=False) from error
