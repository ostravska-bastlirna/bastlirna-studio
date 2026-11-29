"""The synthetic recordings really have the properties their ground truth claims."""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from tests.media_fixtures import MediaFixtures

ANALYSIS_RATE = 8000
FRAME = 1 / 30


def _probe(path: Path) -> dict[str, Any]:
    ffprobe = shutil.which("ffprobe")
    assert ffprobe is not None
    output = subprocess.run(  # noqa: S603 - fixed argument list
        [ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    ).stdout
    data: dict[str, Any] = json.loads(output)
    return data


def _streams(path: Path) -> dict[str, dict[str, Any]]:
    return {stream["codec_type"]: stream for stream in _probe(path)["streams"]}


def _duration(path: Path) -> float:
    return float(_probe(path)["format"]["duration"])


def _audio(path: Path, start: float = 0.0, length: float | None = None) -> np.ndarray:
    ffmpeg = shutil.which("ffmpeg")
    assert ffmpeg is not None
    args = [ffmpeg, "-v", "error", "-ss", str(start), "-i", str(path)]
    if length is not None:
        args += ["-t", str(length)]
    args += ["-map", "0:a:0", "-ac", "1", "-ar", str(ANALYSIS_RATE), "-f", "f32le", "-"]
    raw = subprocess.run(args, capture_output=True, check=True, timeout=60).stdout  # noqa: S603
    return np.frombuffer(raw, dtype=np.float32)


def _lag_seconds(reference: np.ndarray, delayed: np.ndarray) -> float:
    """Seconds by which `delayed` starts later inside `reference` (FFT cross-correlation)."""
    size = 1 << int(np.ceil(np.log2(len(reference) + len(delayed))))
    spectrum = np.fft.rfft(reference, size) * np.conj(np.fft.rfft(delayed, size))
    correlation = np.fft.irfft(spectrum, size)
    return float(np.argmax(correlation)) / ANALYSIS_RATE


def test_streams_and_codecs_match_each_profile(media: MediaFixtures) -> None:
    camera = _streams(media.camera)
    screen = _streams(media.screen)
    silent = _streams(media.screen_silent)
    single = _streams(media.single_video)
    mic = _streams(media.microphone)

    assert set(camera) == {"video", "audio"}
    assert camera["video"]["codec_name"] == "h264"
    assert (camera["video"]["width"], camera["video"]["height"]) == (1280, 720)
    assert set(screen) == {"video", "audio"}
    assert set(silent) == {"video"}, "like OBS without audio"
    assert set(single) == {"video", "audio"}
    assert set(mic) == {"audio"}
    assert mic["audio"]["codec_name"] == "pcm_s24le"
    assert int(mic["audio"]["sample_rate"]) == media.sample_rate


def test_durations_match_the_ground_truth(media: MediaFixtures) -> None:
    assert _duration(media.microphone) == pytest.approx(media.main_duration, abs=0.01)
    assert _duration(media.single_video) == pytest.approx(media.main_duration, abs=0.1)
    assert _duration(media.camera) == pytest.approx(media.camera_truth.duration, abs=0.1)
    assert _duration(media.screen) == pytest.approx(media.screen_truth.duration, abs=0.1)


def test_split_parts_add_up_to_the_whole(media: MediaFixtures) -> None:
    mic_total = sum(_duration(part) for part in media.microphone_parts)
    camera_total = sum(_duration(part) for part in media.camera_parts)

    assert mic_total == pytest.approx(_duration(media.microphone), abs=0.01)
    assert camera_total == pytest.approx(_duration(media.camera), abs=0.2)


def test_camera_offset_is_recoverable_within_one_frame(media: MediaFixtures) -> None:
    lag = _lag_seconds(_audio(media.microphone), _audio(media.camera))

    assert lag == pytest.approx(media.camera_truth.offset, abs=FRAME)


def test_camera_drift_matches_the_declared_scale(media: MediaFixtures) -> None:
    window = 4.0
    early_source, late_source = 1.0, media.camera_truth.duration - window - 1.0

    def measured_offset(source_start: float) -> float:
        expected_main = media.camera_truth.offset + source_start * media.camera_truth.scale
        search_start = expected_main - 0.5
        lag = _lag_seconds(
            _audio(media.microphone, search_start, window + 1.0),
            _audio(media.camera, source_start, window),
        )
        return search_start + lag - source_start

    drift_seconds = measured_offset(late_source) - measured_offset(early_source)
    expected = (late_source - early_source) * (media.camera_truth.scale - 1)

    assert expected > 0.008
    assert drift_seconds == pytest.approx(expected, abs=0.001)


def test_screen_offset_is_recoverable_within_one_frame(media: MediaFixtures) -> None:
    lag = _lag_seconds(_audio(media.microphone), _audio(media.screen))

    assert lag == pytest.approx(media.screen_truth.offset, abs=FRAME)


def test_single_video_carries_the_main_audio(media: MediaFixtures) -> None:
    lag = _lag_seconds(_audio(media.microphone), _audio(media.single_video))

    assert lag == pytest.approx(0.0, abs=FRAME)


def _mean_pixel(path: Path, at: float) -> tuple[int, int, int]:
    ffmpeg = shutil.which("ffmpeg")
    assert ffmpeg is not None
    raw = subprocess.run(  # noqa: S603 - fixed argument list
        [ffmpeg, "-v", "error", "-ss", str(at), "-i", str(path), "-frames:v", "1",
         "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True, timeout=60,
    ).stdout  # fmt: skip
    return raw[0], raw[1], raw[2]


def test_screen_changes_slides_on_schedule(media: MediaFixtures) -> None:
    first = _mean_pixel(media.screen_silent, 1.0)
    same_slide = _mean_pixel(media.screen_silent, 3.0)
    next_slide = _mean_pixel(media.screen_silent, 5.0)

    assert max(abs(a - b) for a, b in zip(first, same_slide, strict=True)) <= 4
    assert max(abs(a - b) for a, b in zip(first, next_slide, strict=True)) > 20


def test_corrupt_file_is_rejected_by_ffprobe(media: MediaFixtures) -> None:
    with pytest.raises(subprocess.CalledProcessError):
        _probe(media.corrupt)
