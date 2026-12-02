"""AI settings from the environment (server-side only)."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from urllib.parse import urlparse


class AISettingsError(ValueError):
    """Missing or invalid AI configuration."""


@dataclass(frozen=True)
class AISettings:
    provider: str
    model: str
    base_url: str
    request_timeout_seconds: float = 300
    max_retries: int = 2
    context_tokens: int = 8192
    chunk_chars: int = 6000
    temperature: float = 0.2
    reels_count: int = 3
    think: bool = False

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> AISettings | None:
        """None when AI is not configured; the ai_editorial stage then fails clearly."""
        source = os.environ if env is None else env
        provider = (source.get("AI_PROVIDER") or "").strip().lower()
        if not provider:
            return None
        if provider != "ollama":
            raise AISettingsError(f"AI_PROVIDER {provider!r} is not supported (only 'ollama')")
        base_url = (source.get("OLLAMA_BASE_URL") or "").strip().rstrip("/")
        parsed = urlparse(base_url)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.path not in {"", "/"}
        ):
            raise AISettingsError("OLLAMA_BASE_URL must be an http(s) origin without a path")

        def number(name: str, default: float, low: float, high: float) -> float:
            raw = source.get(name)
            value = float(raw) if raw else default
            if not low <= value <= high:
                raise AISettingsError(f"{name} must be between {low:g} and {high:g}")
            return value

        think = (source.get("AI_THINK") or "false").strip().lower()
        if think not in {"true", "false"}:
            raise AISettingsError("AI_THINK must be true or false")

        return cls(
            provider=provider,
            think=think == "true",
            model=(source.get("AI_MODEL") or "qwen3.5:4b").strip(),
            base_url=base_url,
            request_timeout_seconds=number("AI_REQUEST_TIMEOUT_SECONDS", 300, 10, 1800),
            max_retries=int(number("AI_MAX_RETRIES", 2, 0, 5)),
            context_tokens=int(number("AI_CONTEXT_TOKENS", 8192, 2048, 65536)),
            chunk_chars=int(number("AI_CHUNK_CHARS", 6000, 1000, 40000)),
            temperature=number("AI_TEMPERATURE", 0.2, 0, 1),
            reels_count=int(number("REELS_COUNT", 3, 0, 10)),
        )
