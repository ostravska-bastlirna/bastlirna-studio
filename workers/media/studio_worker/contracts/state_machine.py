"""Generated from packages/contracts/src/state-machine.ts. Do not edit."""

from typing import Final

RECORDING_STATUSES: Final = (
    "DRAFT",
    "UPLOADING",
    "QUEUED",
    "PROCESSING",
    "AWAITING_REVIEW",
    "RENDERING",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
)
TERMINAL_RECORDING_STATUSES: Final = frozenset(("COMPLETED", "FAILED", "CANCELLED"))
STAGE_NAMES: Final = (
    "ingest",
    "join",
    "probe",
    "proxy",
    "audio",
    "sync",
    "transcript",
    "ai_editorial",
    "edit_plan",
    "highlights",
    "previews",
    "review",
    "layout",
    "brand",
    "render",
    "reels",
    "check",
    "metadata",
    "persist",
)
HUMAN_STAGES: Final = frozenset(("review",))
RENDER_PHASE_STAGES: Final = frozenset(
    ("layout", "brand", "render", "reels", "check", "metadata", "persist")
)

RECORDING_TRANSITIONS: Final[dict[str, frozenset[str]]] = {
    "DRAFT": frozenset(("UPLOADING", "CANCELLED")),
    "UPLOADING": frozenset(("QUEUED", "FAILED", "CANCELLED")),
    "QUEUED": frozenset(("PROCESSING", "CANCELLED")),
    "PROCESSING": frozenset(("AWAITING_REVIEW", "RENDERING", "COMPLETED", "FAILED", "CANCELLED")),
    "AWAITING_REVIEW": frozenset(("PROCESSING", "RENDERING", "COMPLETED", "CANCELLED")),
    "RENDERING": frozenset(("AWAITING_REVIEW", "COMPLETED", "FAILED", "CANCELLED")),
    "FAILED": frozenset(("QUEUED",)),
    "COMPLETED": frozenset(("PROCESSING",)),
    "CANCELLED": frozenset(()),
}

STAGE_TRANSITIONS: Final[dict[str, frozenset[str]]] = {
    "pending": frozenset(("running", "cancelled", "invalidated")),
    "running": frozenset(("succeeded", "failed", "cancelled", "pending")),
    "succeeded": frozenset(("invalidated",)),
    "failed": frozenset(("pending", "invalidated", "cancelled")),
    "invalidated": frozenset(("pending",)),
    "cancelled": frozenset(()),
}
