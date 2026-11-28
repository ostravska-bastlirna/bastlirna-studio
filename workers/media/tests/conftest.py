"""Shared fixtures for all worker tests."""

from __future__ import annotations

import shutil
from pathlib import Path

import pytest

from tests.media_fixtures import MediaFixtures, generate


@pytest.fixture(scope="session")
def media(tmp_path_factory: pytest.TempPathFactory) -> MediaFixtures:
    """Synthetic recordings, generated once per test session."""
    if shutil.which("ffmpeg") is None or shutil.which("ffprobe") is None:
        pytest.skip("ffmpeg and ffprobe are required")
    root: Path = tmp_path_factory.mktemp("media")
    return generate(root)
