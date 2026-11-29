"""Stage handlers bound to their services. Only working stages are registered."""

from __future__ import annotations

from collections.abc import Callable

from studio_worker.ai.stage import ai_editorial
from studio_worker.pipeline.alignment import audio, sync
from studio_worker.pipeline.brand import brand
from studio_worker.pipeline.check import check
from studio_worker.pipeline.edit_plan import edit_plan
from studio_worker.pipeline.editorial import highlights
from studio_worker.pipeline.inputs import ingest, join, probe_stage, proxy
from studio_worker.pipeline.layout import layout
from studio_worker.pipeline.metadata import metadata
from studio_worker.pipeline.persist import persist
from studio_worker.pipeline.reels import previews, reels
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
    "ai_editorial": ai_editorial,
    "edit_plan": edit_plan,
    "highlights": highlights,
    "previews": previews,
    "layout": layout,
    "brand": brand,
    "render": render,
    "reels": reels,
    "check": check,
    "metadata": metadata,
    "persist": persist,
}


def build_stages(services: StageServices) -> StageRegistry:
    def bind(handler: Callable[[StageContext, StageServices], None]) -> StageHandler:
        return lambda ctx: handler(ctx, services)

    return {name: bind(handler) for name, handler in _STAGES.items()}
