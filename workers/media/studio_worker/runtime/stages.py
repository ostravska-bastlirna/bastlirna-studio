"""Stage interface. Real media stages are added in TASK-008..010.

A stage that is not registered fails with `stage_not_implemented`; the worker never
pretends unfinished work succeeded.
"""

from __future__ import annotations

import threading
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from studio_worker.jobs.queue import Claim, Progress
from studio_worker.runtime.process import (
    CommandResult,
    child_environment,
    low_priority,
    run_command,
)
from studio_worker.runtime.settings import WorkerSettings


class StageError(Exception):
    """Expected stage failure with a stable code; `retryable` decides about another attempt."""

    def __init__(self, code: str, message: str, *, retryable: bool) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable


class StageReviewRequiredError(Exception):
    """The check finished with findings that require an organizer decision."""


class StageCancelledError(Exception):
    """Raised inside a stage when the organizer cancelled the recording."""


@dataclass
class StageContext:
    claim: Claim
    settings: WorkerSettings
    workspace: Path
    cancel_event: threading.Event
    report_progress: Callable[[Progress], None]

    def check_cancelled(self) -> None:
        if self.cancel_event.is_set():
            raise StageCancelledError

    def run(
        self,
        argv: Sequence[str],
        *,
        log_name: str,
        timeout_seconds: float | None = None,
        threads: int | None = None,
    ) -> CommandResult:
        """Run a tool with low priority, bounded threads, timeout and cancellation."""
        result = run_command(
            low_priority(argv),
            cwd=self.workspace,
            log_path=self.workspace / "logs" / f"{self.claim.name}-{log_name}.log",
            timeout_seconds=timeout_seconds or self.settings.default_stage_timeout_seconds,
            is_cancelled=self.cancel_event.is_set,
            env=child_environment(threads or self.settings.ffmpeg_threads),
            tail_bytes=self.settings.log_tail_bytes,
            log_max_bytes=self.settings.log_file_max_bytes,
        )
        if result.cancelled:
            raise StageCancelledError
        if result.timed_out:
            raise StageError("timeout", f"{log_name} exceeded its time limit", retryable=False)
        if result.returncode != 0:
            raise StageError(
                "command_failed",
                f"{log_name} exited with {result.returncode}: {result.output_tail[-1500:]}",
                retryable=True,
            )
        return result


StageHandler = Callable[[StageContext], None]
StageRegistry = Mapping[str, StageHandler]

# Filled by the pipeline tasks. Empty on purpose until real stages exist.
DEFAULT_STAGES: StageRegistry = {}
