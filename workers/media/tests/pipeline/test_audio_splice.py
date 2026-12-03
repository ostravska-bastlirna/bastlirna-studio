"""Measure audio discontinuities and duration using the actual FFmpeg cut path."""

from __future__ import annotations

import threading
import wave
from pathlib import Path

import numpy as np

from studio_worker.jobs.queue import Claim
from studio_worker.pipeline.render import _render_audio
from studio_worker.pipeline.timeline import Segment
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import StageContext


def test_hard_cuts_are_declicked_without_changing_samples_or_audio_timing(tmp_path: Path) -> None:
    rate = 48000
    samples = np.concatenate(
        (np.full(rate // 2, 24000, dtype="<i2"), np.full(rate // 2, -24000, dtype="<i2"))
    )
    source = tmp_path / "source.wav"
    with wave.open(str(source), "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        wav.writeframes(samples.tobytes())
    ctx = StageContext(
        Claim("s", "r", "render", 1, "x"),
        WorkerSettings(worker_id="t", database_path=tmp_path / "db", workspace_dir=tmp_path),
        tmp_path,
        threading.Event(),
        lambda _p: None,
    )
    output = _render_audio(
        ctx, source, [Segment(0, 0.2, 0), Segment(0.6, 0.8, 0.2)], 0, 0, tmp_path
    )
    with wave.open(str(output), "rb") as wav:
        audio = (
            np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").reshape(
                -1, wav.getnchannels()
            )[:, 0]
            / 32768.0
        )
    assert len(audio) == 19200
    assert np.max(np.abs(np.diff(audio[9500:9700]))) < 0.02
    assert abs(audio[4800]) > 0.4
    assert abs(audio[14400]) > 0.4
