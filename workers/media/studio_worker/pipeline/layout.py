"""Stage layout: choose the composition of the lecture video before rendering.

Runs after review, so it sees the confirmed synchronization: a screen recording whose
offset is not trusted stops here (sync_unconfirmed) instead of half way through render.
"""

from __future__ import annotations

from studio_worker.pipeline.composition import plan_layout
from studio_worker.pipeline.render import _alignment
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.workdir import read_manifest, write_manifest
from studio_worker.runtime.stages import StageContext, StageError


def layout(ctx: StageContext, _services: StageServices) -> None:
    probe_data = read_manifest(ctx.workspace, "probe.json")
    camera_role = "video" if probe_data["profile"] == "single_video" else "camera"
    roles = [
        role for role in ("screen", camera_role) if _alignment(ctx, probe_data, role) is not None
    ]
    if camera_role not in roles:
        raise StageError("invalid_input", f"no {camera_role} video to render", retryable=False)
    write_manifest(ctx.workspace, "layout.json", plan_layout(roles))
