"""Admission control: new work starts only while the host has headroom (PLAN.md R11).

Probes are injectable so the rules can be tested without filling a disk. Default probes
use only unprivileged sources: statvfs, /proc/meminfo, cgroup v2 files and load average.
"""

from __future__ import annotations

import os
import shutil
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.workspace import directory_size


def _proc_mem_available() -> int | None:
    try:
        for line in Path("/proc/meminfo").read_text(encoding="ascii").splitlines():
            if line.startswith("MemAvailable:"):
                return int(line.split()[1]) * 1024
    except OSError:
        return None
    return None


def _cgroup_headroom() -> int | None:
    """Remaining memory under the container's cgroup v2 limit, if one is set."""
    try:
        limit = Path("/sys/fs/cgroup/memory.max").read_text(encoding="ascii").strip()
        current = Path("/sys/fs/cgroup/memory.current").read_text(encoding="ascii").strip()
    except OSError:
        return None
    if limit == "max":
        return None
    return max(0, int(limit) - int(current))


def default_available_memory() -> int | None:
    values = [v for v in (_proc_mem_available(), _cgroup_headroom()) if v is not None]
    return min(values) if values else None


def default_load_per_cpu() -> float | None:
    try:
        return os.getloadavg()[0] / (os.cpu_count() or 1)
    except OSError:
        return None


@dataclass(frozen=True)
class Probes:
    free_disk: Callable[[Path], int] = field(default=lambda path: shutil.disk_usage(path).free)
    workspace_size: Callable[[Path], int] = field(default=directory_size)
    available_memory: Callable[[], int | None] = field(default=default_available_memory)
    load_per_cpu: Callable[[], float | None] = field(default=default_load_per_cpu)


@dataclass(frozen=True)
class Admission:
    allowed: bool
    reasons: tuple[str, ...]
    # Stable codes for the UI (low_disk, workspace_full, low_memory, high_load).
    codes: tuple[str, ...] = ()


def check_admission(settings: WorkerSettings, probes: Probes | None = None) -> Admission:
    probe = probes or Probes()
    settings.workspace_dir.mkdir(parents=True, exist_ok=True)
    reasons: list[str] = []
    codes: list[str] = []
    free = probe.free_disk(settings.workspace_dir)
    if free < settings.min_free_disk_bytes:
        reasons.append(f"free disk {free // 1024**3} GiB below minimum")
        codes.append("low_disk")
    used = probe.workspace_size(settings.workspace_dir)
    if used >= settings.workspace_max_bytes:
        reasons.append(f"workspace {used // 1024**3} GiB at or above maximum")
        codes.append("workspace_full")
    memory = probe.available_memory()
    if memory is not None and memory < settings.min_available_memory_bytes:
        reasons.append(f"available memory {memory // 1024**2} MiB below minimum")
        codes.append("low_memory")
    load = probe.load_per_cpu()
    if load is not None and load > settings.max_load_per_cpu:
        reasons.append(f"load {load:.2f} per CPU above maximum")
        codes.append("high_load")
    return Admission(allowed=not reasons, reasons=tuple(reasons), codes=tuple(codes))
