"""Generated Pydantic models must judge the shared fixtures exactly like the Zod contracts.

Fixtures are exported from packages/contracts by `pnpm contracts:generate`.
"""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from studio_worker.contracts.artifact import Artifact
from studio_worker.contracts.chapters import Chapters
from studio_worker.contracts.edit_decisions import EditDecisions
from studio_worker.contracts.highlights import Highlights
from studio_worker.contracts.recording import Recording
from studio_worker.contracts.recording_input import RecordingInput
from studio_worker.contracts.stage import Stage
from studio_worker.contracts.transcript import Transcript
from studio_worker.contracts.youtube import Youtube

FIXTURES = Path(__file__).resolve().parents[3] / "packages" / "contracts" / "fixtures"

MODELS: dict[str, type[BaseModel]] = {
    "artifact": Artifact,
    "chapters": Chapters,
    "edit_decisions": EditDecisions,
    "highlights": Highlights,
    "recording": Recording,
    "recording_input": RecordingInput,
    "stage": Stage,
    "transcript": Transcript,
    "youtube": Youtube,
}


def _cases(kind: str) -> list[tuple[str, int, Any]]:
    cases: list[tuple[str, int, Any]] = []
    for name in sorted(MODELS):
        data = json.loads((FIXTURES / f"{name}.json").read_text(encoding="utf-8"))
        cases.extend((name, index, item) for index, item in enumerate(data[kind]))
    return cases


def test_every_exported_contract_has_a_model() -> None:
    exported = {path.stem for path in FIXTURES.glob("*.json")}

    assert exported == set(MODELS)


@pytest.mark.parametrize(("name", "index", "payload"), _cases("valid"))
def test_valid_fixtures_pass(name: str, index: int, payload: Any) -> None:
    MODELS[name].model_validate(payload)


@pytest.mark.parametrize(("name", "index", "payload"), _cases("invalid"))
def test_invalid_fixtures_fail(name: str, index: int, payload: Any) -> None:
    with pytest.raises(ValidationError):
        MODELS[name].model_validate(payload)
