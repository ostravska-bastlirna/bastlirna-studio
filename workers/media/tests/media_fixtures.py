"""Synthetic recordings with known ground truth for pipeline tests (TASK-007).

Everything is generated with FFmpeg at test time; no media binaries are committed.

Ground truth uses the pipeline's time convention:
    main_audio_time = offset + source_time * scale
where `scale` models clock drift (scale > 1: the source clock runs slow).

Signal: band-limited pink noise with on/off bursts, so cross-correlation has a single
clear peak and silence detection has real gaps, like speech.
"""

from __future__ import annotations

import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path

SAMPLE_RATE = 48_000
FPS = 30
MAIN_DURATION = 20.0
MASTER_DURATION = 24.0

CAMERA_OFFSET = 1.5
# Exaggerated so a 20 s fixture shows measurable drift (real cameras: ~20-100 ppm over 45 min).
CAMERA_DRIFT_PPM = 1000.0
CAMERA_MAIN_SPAN = 18.0  # main-audio seconds covered by the camera
SCREEN_OFFSET = 0.8
SCREEN_MAIN_SPAN = 18.0
SLIDE_SECONDS = 4.0
SPLIT_AT = 8.0


@dataclass(frozen=True)
class SourceTruth:
    offset: float
    scale: float
    duration: float


@dataclass(frozen=True)
class MediaFixtures:
    root: Path
    microphone: Path
    microphone_parts: tuple[Path, Path]
    camera: Path
    camera_parts: tuple[Path, Path]
    screen: Path
    screen_silent: Path
    single_video: Path
    corrupt: Path
    camera_truth: SourceTruth
    screen_truth: SourceTruth
    main_duration: float = MAIN_DURATION
    sample_rate: int = SAMPLE_RATE
    fps: int = FPS


def _ffmpeg(*args: str) -> None:
    binary = shutil.which("ffmpeg")
    if binary is None:
        raise RuntimeError("ffmpeg is required for media fixtures")
    subprocess.run(  # noqa: S603 - fixed argument list, no shell
        [binary, "-hide_banner", "-nostdin", "-loglevel", "error", "-y", *args],
        check=True,
        timeout=300,
        env={**os.environ, "OMP_NUM_THREADS": "2"},
    )


_X264 = (
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "38",
    "-pix_fmt",
    "yuv420p",
    "-threads",
    "2",
)


def generate(root: Path) -> MediaFixtures:
    root.mkdir(parents=True, exist_ok=True)
    master = root / "master.wav"
    # Speech-like bursts: on for 0.7 s of every 1.3 s, 4 kHz low-pass, fixed seed.
    _ffmpeg(
        "-f", "lavfi", "-i",
        f"anoisesrc=d={MASTER_DURATION}:c=pink:r={SAMPLE_RATE}:a=0.6:seed=7",
        "-af", "volume='if(lt(mod(t,1.3),0.7),1,0.03)':eval=frame,lowpass=f=4000",
        "-ac", "1", "-c:a", "pcm_s16le", str(master),
    )  # fmt: skip

    microphone = root / "microphone.wav"
    _ffmpeg("-i", str(master), "-t", str(MAIN_DURATION), "-c:a", "pcm_s24le", str(microphone))
    mic_parts = (root / "microphone-part1.wav", root / "microphone-part2.wav")
    _ffmpeg("-i", str(microphone), "-t", "12", "-c:a", "pcm_s24le", str(mic_parts[0]))
    _ffmpeg("-ss", "12", "-i", str(microphone), "-c:a", "pcm_s24le", str(mic_parts[1]))

    # Camera: starts CAMERA_OFFSET s after the microphone, quieter, with clock drift.
    scale = 1 + CAMERA_DRIFT_PPM * 1e-6
    camera_duration = CAMERA_MAIN_SPAN / scale
    camera_audio = root / "camera-audio.wav"
    _ffmpeg(
        "-ss", str(CAMERA_OFFSET), "-t", str(CAMERA_MAIN_SPAN), "-i", str(master),
        "-af", f"asetrate={SAMPLE_RATE * scale:.6f},aresample={SAMPLE_RATE},volume=0.4",
        "-ac", "1", "-c:a", "pcm_s16le", str(camera_audio),
    )  # fmt: skip
    camera = root / "camera.mp4"
    _ffmpeg(
        "-f", "lavfi", "-i", f"testsrc2=s=1280x720:r={FPS}:d={camera_duration:.6f}",
        "-i", str(camera_audio),
        *_X264, "-c:a", "aac", "-b:a", "64k", "-shortest", str(camera),
    )  # fmt: skip
    camera_parts = (root / "camera-part1.mp4", root / "camera-part2.mp4")
    _ffmpeg(
        "-i",
        str(camera),
        "-t",
        str(SPLIT_AT),
        *_X264,
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        str(camera_parts[0]),
    )
    _ffmpeg(
        "-ss",
        str(SPLIT_AT),
        "-i",
        str(camera),
        *_X264,
        "-c:a",
        "aac",
        "-b:a",
        "64k",
        str(camera_parts[1]),
    )

    # Screen with quiet room audio (OBS recording the laptop microphone) and a silent
    # variant (OBS without audio). A new "slide" every SLIDE_SECONDS.
    slides = (
        f"color=c=0x2060a0:s=1280x720:r={FPS}:d={SCREEN_MAIN_SPAN},"
        f"hue=h='floor(t/{SLIDE_SECONDS})*70'"
    )
    screen_audio = root / "screen-audio.wav"
    _ffmpeg(
        "-ss", str(SCREEN_OFFSET), "-t", str(SCREEN_MAIN_SPAN), "-i", str(master),
        "-af", "volume=0.2", "-ac", "1", "-c:a", "pcm_s16le", str(screen_audio),
    )  # fmt: skip
    screen = root / "screen.mkv"
    _ffmpeg(
        "-f", "lavfi", "-i", slides, "-i", str(screen_audio),
        *_X264, "-c:a", "aac", "-b:a", "64k", "-shortest", str(screen),
    )  # fmt: skip
    screen_silent = root / "screen-silent.mkv"
    _ffmpeg("-f", "lavfi", "-i", slides, *_X264, "-an", str(screen_silent))

    # Single video with the main audio embedded (profile 3).
    single = root / "single.mp4"
    _ffmpeg(
        "-f", "lavfi", "-i", f"testsrc2=s=1280x720:r={FPS}:d={MAIN_DURATION}",
        "-i", str(microphone), *_X264, "-c:a", "aac", "-b:a", "96k", "-shortest", str(single),
    )  # fmt: skip

    corrupt = root / "corrupt.mp4"
    corrupt.write_bytes(b"\x00\x00\x00\x18ftypmp42" + bytes(range(256)) * 16)

    master.unlink()
    camera_audio.unlink()
    screen_audio.unlink()
    return MediaFixtures(
        root=root,
        microphone=microphone,
        microphone_parts=mic_parts,
        camera=camera,
        camera_parts=camera_parts,
        screen=screen,
        screen_silent=screen_silent,
        single_video=single,
        corrupt=corrupt,
        camera_truth=SourceTruth(offset=CAMERA_OFFSET, scale=scale, duration=camera_duration),
        screen_truth=SourceTruth(offset=SCREEN_OFFSET, scale=1.0, duration=SCREEN_MAIN_SPAN),
    )
