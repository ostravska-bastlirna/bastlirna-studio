"""Dependencies the pipeline stages need beyond their StageContext."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path

from studio_worker.ai.provider import LLMProvider
from studio_worker.ai.settings import AISettings
from studio_worker.storage.store import ObjectStore


@dataclass(frozen=True)
class TranscribeRequest:
    audio: Path
    output: Path
    language: str
    prompt: str
    threads: int


# Builds the argv of a transcription subprocess. Production: faster-whisper CLI; tests: fake.
TranscriberCommand = Callable[[TranscribeRequest], Sequence[str]]


@dataclass(frozen=True)
class StageServices:
    store: ObjectStore
    transcriber: TranscriberCommand
    llm: LLMProvider | None = None
    ai: AISettings | None = None
