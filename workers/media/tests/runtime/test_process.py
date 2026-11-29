from __future__ import annotations

import os
import sys
import threading
import time
from pathlib import Path

import pytest

from studio_worker.runtime.process import (
    CommandResult,
    child_environment,
    low_priority,
    run_command,
)

PY = sys.executable


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _wait_dead(pids: list[int], seconds: float = 5) -> bool:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if not any(_alive(pid) for pid in pids):
            return True
        time.sleep(0.1)
    return False


def _spawner(tmp_path: Path, *, leader_waits: bool) -> list[str]:
    """Leader starts a grandchild, records both PIDs, then waits or exits."""
    pids = tmp_path / "pids.txt"
    code = (
        "import os, subprocess, sys, time\n"
        f"child = subprocess.Popen([{PY!r}, '-c', 'import time; time.sleep(300)'])\n"
        f"open({str(pids)!r}, 'w').write(f'{{os.getpid()}} {{child.pid}}')\n"
        + ("time.sleep(300)\n" if leader_waits else "")
    )
    return [PY, "-c", code]


def _read_pids(tmp_path: Path) -> list[int]:
    path = tmp_path / "pids.txt"
    deadline = time.monotonic() + 10
    while not path.exists() or not path.read_text():
        assert time.monotonic() < deadline, "spawner did not start"
        time.sleep(0.05)
    return [int(pid) for pid in path.read_text().split()]


def test_cancel_terminates_the_whole_process_tree(tmp_path: Path) -> None:
    cancel = threading.Event()
    result_holder: list[CommandResult] = []

    def run() -> None:
        result_holder.append(
            run_command(
                _spawner(tmp_path, leader_waits=True),
                cwd=tmp_path,
                log_path=tmp_path / "log.txt",
                timeout_seconds=60,
                is_cancelled=cancel.is_set,
                env=child_environment(1),
                kill_grace_seconds=1,
            )
        )

    thread = threading.Thread(target=run)
    thread.start()
    pids = _read_pids(tmp_path)
    cancel.set()
    thread.join(timeout=20)

    result = result_holder[0]
    assert result.cancelled is True
    assert _wait_dead(pids), "a process of the tree survived cancellation"


def test_background_children_do_not_outlive_their_leader(tmp_path: Path) -> None:
    result = run_command(
        _spawner(tmp_path, leader_waits=False),
        cwd=tmp_path,
        log_path=tmp_path / "log.txt",
        timeout_seconds=60,
        is_cancelled=lambda: False,
        env=child_environment(1),
    )

    assert result.ok
    assert _wait_dead(_read_pids(tmp_path))


def test_timeout_kills_the_command(tmp_path: Path) -> None:
    started = time.monotonic()
    result = run_command(
        [PY, "-c", "import time; time.sleep(60)"],
        cwd=tmp_path,
        log_path=tmp_path / "log.txt",
        timeout_seconds=1,
        is_cancelled=lambda: False,
        env=child_environment(1),
        kill_grace_seconds=1,
    )

    assert result.timed_out
    assert not result.ok
    assert time.monotonic() - started < 10


def test_output_is_bounded_in_memory_and_on_disk(tmp_path: Path) -> None:
    code = (
        "import sys\n"
        "for i in range(50_000): sys.stdout.write('x' * 99 + '\\n')\n"
        "print('END-MARKER')"
    )
    result = run_command(
        [PY, "-c", code],
        cwd=tmp_path,
        log_path=tmp_path / "log.txt",
        timeout_seconds=60,
        is_cancelled=lambda: False,
        env=child_environment(1),
        tail_bytes=1024,
        log_max_bytes=1024 * 1024,
    )

    assert result.ok
    assert (tmp_path / "log.txt").stat().st_size == 1024 * 1024
    assert result.dropped_bytes == 5_000_011 - 1024 * 1024
    assert len(result.output_tail) <= 1024
    assert result.output_tail.rstrip().endswith("END-MARKER")


def test_child_environment_is_an_allowlist(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("S3_SECRET_ACCESS_KEY", "must-not-leak")
    code = "import os; print(os.environ.get('S3_SECRET_ACCESS_KEY'), os.environ['OMP_NUM_THREADS'])"
    result = run_command(
        [PY, "-c", code],
        cwd=tmp_path,
        log_path=tmp_path / "log.txt",
        timeout_seconds=30,
        is_cancelled=lambda: False,
        env=child_environment(3),
    )

    assert result.output_tail.strip() == "None 3"


def test_nonzero_exit_is_reported(tmp_path: Path) -> None:
    result = run_command(
        [PY, "-c", "import sys; print('boom'); sys.exit(3)"],
        cwd=tmp_path,
        log_path=tmp_path / "log.txt",
        timeout_seconds=30,
        is_cancelled=lambda: False,
        env=child_environment(1),
    )

    assert (result.returncode, result.ok) == (3, False)
    assert "boom" in result.output_tail


@pytest.mark.parametrize("argv", [[], [""], ["sh", ""]])
def test_rejects_empty_arguments(tmp_path: Path, argv: list[str]) -> None:
    with pytest.raises(ValueError):
        run_command(
            argv,
            cwd=tmp_path,
            log_path=tmp_path / "log.txt",
            timeout_seconds=1,
            is_cancelled=lambda: False,
            env={},
        )


def test_low_priority_prefixes_nice() -> None:
    wrapped = low_priority(["ffmpeg", "-version"])

    assert wrapped[-2:] == ["ffmpeg", "-version"]
    assert any(part.endswith("nice") for part in wrapped[:-2])
