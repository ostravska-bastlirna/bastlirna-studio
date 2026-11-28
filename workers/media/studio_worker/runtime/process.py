"""Run external tools (FFmpeg, Whisper, Remotion) under the worker's control.

- Explicit argument lists only; never a shell string.
- Each command gets its own process group, so cancellation and timeouts terminate the
  whole tree, including grandchildren.
- Output is streamed to a size-capped log file and a small in-memory tail.
- The child environment is an allowlist: storage and other credentials never reach it.
- Commands run with low CPU (and, where available, I/O) priority.
"""

from __future__ import annotations

import contextlib
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from collections import deque
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

_ENV_ALLOWLIST = ("PATH", "HOME", "LANG", "LC_ALL", "TZ", "TMPDIR")
_THREAD_VARIABLES = (
    "OMP_NUM_THREADS",
    "OPENBLAS_NUM_THREADS",
    "MKL_NUM_THREADS",
    "NUMEXPR_NUM_THREADS",
    "VECLIB_MAXIMUM_THREADS",
)
_POLL_SECONDS = 0.2


@dataclass(frozen=True)
class CommandResult:
    returncode: int | None
    timed_out: bool
    cancelled: bool
    output_tail: str
    log_path: Path
    dropped_bytes: int

    @property
    def ok(self) -> bool:
        return self.returncode == 0 and not self.timed_out and not self.cancelled


def child_environment(threads: int, extra: Mapping[str, str] | None = None) -> dict[str, str]:
    env = {name: os.environ[name] for name in _ENV_ALLOWLIST if name in os.environ}
    env.update({name: str(threads) for name in _THREAD_VARIABLES})
    if extra:
        env.update(extra)
    return env


def low_priority(argv: Sequence[str]) -> list[str]:
    """Prefix with `nice` and, on Linux, `ionice -c3` (idle I/O class) when available."""
    prefix: list[str] = []
    nice = shutil.which("nice")
    if nice:
        prefix += [nice, "-n", "10"]
    ionice = shutil.which("ionice")
    if ionice and sys.platform.startswith("linux"):
        prefix += [ionice, "-c", "3"]
    return [*prefix, *argv]


def _kill_group(process: subprocess.Popen[bytes], grace_seconds: float) -> None:
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    with contextlib.suppress(subprocess.TimeoutExpired):
        process.wait(timeout=grace_seconds)
    # Grandchildren may outlive the leader; always finish the group with SIGKILL.
    with contextlib.suppress(ProcessLookupError):
        os.killpg(process.pid, signal.SIGKILL)
    process.wait()


def run_command(
    argv: Sequence[str],
    *,
    cwd: Path,
    log_path: Path,
    timeout_seconds: float,
    is_cancelled: Callable[[], bool],
    env: Mapping[str, str],
    tail_bytes: int = 16 * 1024,
    log_max_bytes: int = 32 * 1024**2,
    kill_grace_seconds: float = 10,
) -> CommandResult:
    if not argv or not all(isinstance(part, str) and part for part in argv):
        raise ValueError("argv must be a non-empty list of non-empty strings")
    log_path.parent.mkdir(parents=True, exist_ok=True)
    tail: deque[bytes] = deque()
    tail_size = 0
    written = 0
    dropped = 0
    lock = threading.Lock()

    process = subprocess.Popen(  # noqa: S603 - argv list, no shell
        list(argv),
        cwd=cwd,
        env=dict(env),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    stdout = process.stdout
    if stdout is None:  # pragma: no cover - guaranteed by stdout=PIPE
        raise RuntimeError("no stdout pipe")

    def pump() -> None:
        nonlocal tail_size, written, dropped
        with log_path.open("wb") as log:
            for chunk in iter(lambda: os.read(stdout.fileno(), 64 * 1024), b""):
                with lock:
                    room = log_max_bytes - written
                    if room > 0:
                        log.write(chunk[:room])
                        written += min(room, len(chunk))
                    dropped += max(0, len(chunk) - max(room, 0))
                    tail.append(chunk)
                    tail_size += len(chunk)
                    while tail_size - len(tail[0]) >= tail_bytes:
                        tail_size -= len(tail.popleft())

    reader = threading.Thread(target=pump, name="command-output", daemon=True)
    reader.start()

    deadline = time.monotonic() + timeout_seconds
    timed_out = cancelled = False
    while process.poll() is None:
        if is_cancelled():
            cancelled = True
            _kill_group(process, kill_grace_seconds)
            break
        if time.monotonic() > deadline:
            timed_out = True
            _kill_group(process, kill_grace_seconds)
            break
        time.sleep(_POLL_SECONDS)
    else:
        # The leader exited; make sure no background child keeps running.
        with contextlib.suppress(ProcessLookupError):
            os.killpg(process.pid, signal.SIGKILL)
    reader.join(timeout=5)
    with lock:
        text = b"".join(tail)[-tail_bytes:].decode("utf-8", errors="replace")
    return CommandResult(
        returncode=process.returncode,
        timed_out=timed_out,
        cancelled=cancelled,
        output_tail=text,
        log_path=log_path,
        dropped_bytes=dropped,
    )
