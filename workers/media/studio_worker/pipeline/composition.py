"""Composition of the 1920x1080 lecture video: where screen, camera and branding go.

Derived from the Bastlírna brand manual (docs/brand.md: #05080C background, 1 px #1C5A72
frames, 8 px spacing grid). The video application of the manual awaits approval on a
sample (PLAN.md Q11). Shared by the layout stage (decides) and render (draws).
"""

from __future__ import annotations

from collections.abc import Collection
from pathlib import Path
from typing import Any

from studio_worker.pipeline.workdir import read_manifest

WIDTH, HEIGHT = 1920, 1080
BACKGROUND = "0x05080C"
FRAME_COLOR = "0x1C5A72"
MARGIN = 48
SCREEN_BOX = (48, 135, 1440, 810)  # x, y, w, h
CAMERA_BOX = (1488, 135, 384, 384)
LOWER_THIRD_SECONDS = 8.0
LOWER_THIRD_HEIGHT = 120

Box = tuple[int, int, int, int]


def plan_layout(roles: Collection[str]) -> dict[str, Any]:
    """Layout for the given synchronized video roles (`screen`, `camera` or `video`)."""
    if "screen" in roles:
        cx, cy, cw, ch = CAMERA_BOX
        # Speaker card directly below the camera, same width.
        lower_third: Box = (cx, cy + ch + 24, cw, LOWER_THIRD_HEIGHT)
        return {
            "version": 1,
            "layout": "screen_camera",
            "canvas": [WIDTH, HEIGHT],
            "boxes": {"screen": list(SCREEN_BOX), "camera": list(CAMERA_BOX)},
            "lower_third": {"box": list(lower_third), "seconds": LOWER_THIRD_SECONDS},
        }
    lower_third = (MARGIN, HEIGHT - MARGIN - LOWER_THIRD_HEIGHT, 720, LOWER_THIRD_HEIGHT)
    return {
        "version": 1,
        "layout": "camera",
        "canvas": [WIDTH, HEIGHT],
        "boxes": {"camera": [0, 0, WIDTH, HEIGHT]},
        "lower_third": {"box": list(lower_third), "seconds": LOWER_THIRD_SECONDS},
    }


def load_layout(workspace: Path, roles: Collection[str]) -> dict[str, Any]:
    """The layout chosen by the layout stage, or the default for these roles."""
    if (workspace / "work" / "layout.json").exists():
        return read_manifest(workspace, "layout.json")
    return plan_layout(roles)


def box(layout: dict[str, Any], name: str) -> Box | None:
    value = layout["boxes"].get(name)
    if value is None:
        return None
    x, y, w, h = (int(item) for item in value)
    return x, y, w, h
