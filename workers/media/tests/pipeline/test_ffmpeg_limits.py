from __future__ import annotations

import threading
from collections.abc import Sequence
from pathlib import Path

import pytest

from studio_worker.jobs.queue import Claim
from studio_worker.pipeline.media import ffmpeg
from studio_worker.runtime.process import CommandResult
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import StageContext


@pytest.mark.parametrize("override, expected", [(None, "2"), (1, "1")])
def test_ffmpeg_bounds_filter_pools_with_the_effective_thread_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, override: int | None, expected: str
) -> None:
    # Codec -threads alone leaves auto_scale/overlay filter pools sized to host CPUs.
    commands: list[list[str]] = []

    def run(
        self: StageContext,
        argv: Sequence[str],
        *,
        log_name: str,
        threads: int | None = None,
    ) -> CommandResult:
        commands.append(list(argv))
        return CommandResult(0, False, False, "", tmp_path / "ffmpeg.log", 0)

    monkeypatch.setattr(StageContext, "run", run)
    monkeypatch.setenv("FFMPEG_BIN", "/test/ffmpeg")
    ctx = StageContext(
        Claim("s", "r", "previews", 1, "x"),
        WorkerSettings(
            worker_id="t",
            database_path=tmp_path / "db.sqlite",
            workspace_dir=tmp_path,
            ffmpeg_threads=2,
        ),
        tmp_path,
        threading.Event(),
        lambda _p: None,
    )

    ffmpeg(ctx, "-i", "camera.mp4", "out.mp4", log_name="preview", threads=override)

    command = commands[0]
    for option in ("-filter_threads", "-filter_complex_threads"):
        assert option in command
        assert command[command.index(option) + 1] == expected
        assert command.index(option) < command.index("-i")
