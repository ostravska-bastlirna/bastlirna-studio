from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from studio_worker.pipeline.media import best_lag, envelope
from studio_worker.pipeline.transcript import build_transcript, validate_transcript
from studio_worker.runtime.stages import StageError
from tests.media_fixtures import MediaFixtures

RATE = 8000


def _noise(seconds: float, seed: int = 1) -> np.ndarray:
    return np.random.default_rng(seed).standard_normal(int(seconds * RATE)).astype(np.float32)


def test_best_lag_finds_positive_and_negative_offsets() -> None:
    signal = _noise(6)
    later = signal[int(1.25 * RATE) :]
    earlier = np.concatenate([_noise(0.75, seed=2), signal])

    assert best_lag(signal, later, RATE).lag == pytest.approx(1.25, abs=1 / RATE)
    assert best_lag(signal, earlier, RATE, min_lag=-2).lag == pytest.approx(-0.75, abs=1 / RATE)
    assert best_lag(signal, later, RATE).clarity > 5


def test_envelope_is_short_and_centered() -> None:
    env = envelope(_noise(2))

    assert len(env) == 400
    assert abs(float(env.mean())) < 1e-4


def _raw(
    words: list[tuple[str, float, float]], start: float = 0.0, end: float = 10.0
) -> dict[str, Any]:
    return {
        "model": "fake",
        "segments": [
            {
                "id": 0,
                "start": start,
                "end": end,
                "text": " ".join(w for w, _, _ in words),
                "words": [
                    {"text": w, "start": s, "end": e, "probability": 0.9} for w, s, e in words
                ],
            },
            {"id": 1, "start": 5.0, "end": 5.0, "text": "", "words": []},
        ],
    }


def test_sentences_split_on_punctuation_and_long_pauses() -> None:
    data = build_transcript(
        _raw([("Ahoj.", 0.1, 0.5), ("Tohle", 0.6, 0.9), ("je", 1.0, 1.1), ("test", 3.0, 3.4)]),
        "cs",
    )

    assert [s["text"] for s in data["sentences"]] == ["Ahoj.", "Tohle je", "test"]
    assert [s["id"] for s in data["sentences"]] == ["S0001", "S0002", "S0003"]
    assert len(data["segments"]) == 1, "zero-length segments are dropped"
    validate_transcript(data, audio_duration=10.0)


def test_validation_rejects_bad_references_and_ranges() -> None:
    data = build_transcript(_raw([("Ahoj.", 0.1, 0.5), ("Svět.", 0.6, 0.9)]), "cs")
    data["sentences"][1]["lastWord"] = 7
    with pytest.raises(StageError, match="references missing words"):
        validate_transcript(data, audio_duration=10.0)

    beyond = build_transcript(_raw([("Ahoj.", 0.1, 0.5)], end=30.0), "cs")
    with pytest.raises(StageError, match="invalid time range"):
        validate_transcript(beyond, audio_duration=10.0)

    broken = build_transcript(_raw([("Ahoj.", 0.1, 0.5)]), "cs")
    broken["sentences"][0]["id"] = "sentence-1"
    with pytest.raises(StageError, match="contract"):
        validate_transcript(broken, audio_duration=10.0)


@pytest.mark.slow
@pytest.mark.skipif(os.environ.get("RUN_WHISPER_TESTS") != "1", reason="set RUN_WHISPER_TESTS=1")
def test_real_faster_whisper_cli_runs(media: MediaFixtures, tmp_path: Path) -> None:
    """Opt-in: downloads the `tiny` model. The synthetic audio has no speech, so only
    the process contract is checked: it exits 0 and writes valid raw JSON."""
    if shutil.which("ffmpeg") is None:
        pytest.skip("ffmpeg missing")
    output = tmp_path / "raw.json"
    samples = tmp_path / "audio.f32"
    subprocess.run(  # noqa: S603 - fixed argument list
        [shutil.which("ffmpeg") or "ffmpeg", "-v", "error", "-i", str(media.microphone),
         "-ac", "1", "-ar", "16000", "-f", "f32le", str(samples)],
        check=True, timeout=120,
    )  # fmt: skip
    subprocess.run(  # noqa: S603 - fixed argument list
        [sys.executable, "-m", "studio_worker.pipeline.transcribe_cli",
         "--audio", str(samples), "--output", str(output), "--language", "cs",
         "--model", "tiny", "--threads", "2"],
        check=True, timeout=600,
    )  # fmt: skip
    data = build_transcript(__import__("json").loads(output.read_text()), "cs")
    validate_transcript(data, audio_duration=media.main_duration)
