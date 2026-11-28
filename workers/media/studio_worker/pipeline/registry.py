"""Stage handlers bound to their services. Only working stages are registered."""

from __future__ import annotations

from collections.abc import Callable

from studio_worker.pipeline.alignment import audio, sync
from studio_worker.pipeline.inputs import ingest, join, probe_stage, proxy
from studio_worker.pipeline.render import render
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.transcript import transcript
from studio_worker.runtime.stages import StageContext, StageHandler, StageRegistry

_STAGES: dict[str, Callable[[StageContext, StageServices], None]] = {
    "ingest": ingest,
    "join": join,
    "probe": probe_stage,
    "proxy": proxy,
    "audio": audio,
    "sync": sync,
    "transcript": transcript,
    "render": render,
}


def build_stages(services: StageServices) -> StageRegistry:
    def bind(handler: Callable[[StageContext, StageServices], None]) -> StageHandler:
        return lambda ctx: handler(ctx, services)

    return {name: bind(handler) for name, handler in _STAGES.items()}
