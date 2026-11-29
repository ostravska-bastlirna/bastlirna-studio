"""Opt-in: run the editorial flow against a real Ollama (RUN_OLLAMA_TESTS=1, OLLAMA_BASE_URL).

Checks the provider contract and that whatever the model answers passes validation or is
flagged for review. It says nothing about editorial quality; that needs real talks.
"""

from __future__ import annotations

import os

import pytest

from studio_worker.ai.editorial import run_editorial
from studio_worker.ai.provider import OllamaProvider
from studio_worker.ai.settings import AISettings
from tests.ai.test_editorial import _inputs

pytestmark = [
    pytest.mark.slow,
    pytest.mark.skipif(os.environ.get("RUN_OLLAMA_TESTS") != "1", reason="set RUN_OLLAMA_TESTS=1"),
]


def test_real_model_output_is_validated() -> None:
    settings = AISettings.from_env()
    assert settings is not None, "set AI_PROVIDER=ollama and OLLAMA_BASE_URL"

    result = run_editorial(_inputs(), OllamaProvider(settings))

    assert result.requests
    for highlight in result.highlights:
        assert 30 <= highlight["end"] - highlight["start"] <= 60
    assert result.youtube is not None or result.review_required
