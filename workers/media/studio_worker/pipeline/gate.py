"""Automatic mode: may the review step be skipped for this recording?

Conservative by design: any doubt keeps the recording in AWAITING_REVIEW with a reason.
"""

from __future__ import annotations

import json
from pathlib import Path

from studio_worker.pipeline.timeline import validate_decisions
from studio_worker.runtime.stages import StageError


def automatic_review_blockers(workspace: Path) -> list[str]:
    work = workspace / "work"
    reasons: list[str] = []
    ai_path = work / "ai.json"
    if ai_path.exists():
        ai = json.loads(ai_path.read_text(encoding="utf-8"))
        if ai.get("review_required"):
            reasons += [f"AI: {reason}" for reason in ai.get("review_reasons", [])] or [
                "AI asked for review"
            ]
    sync_path = work / "sync.json"
    if sync_path.exists():
        for role, entry in json.loads(sync_path.read_text(encoding="utf-8"))["sources"].items():
            if entry.get("confidence") != "high":
                reasons.append(f"{role} synchronization confidence is {entry.get('confidence')}")
    decisions_path = work / "edit_decisions.json"
    if decisions_path.exists():
        try:
            validate_decisions(json.loads(decisions_path.read_text(encoding="utf-8")), float("inf"))
        except StageError as error:
            reasons.append(f"edit decisions are invalid: {error.message}")
    return reasons
