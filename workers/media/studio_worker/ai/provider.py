"""LLM provider interface and the Ollama implementation.

Providers only turn (system, user, JSON Schema) into parsed JSON. They get no tools, no
shell, no files and no credentials beyond their own endpoint. Adding Anthropic, OpenAI
or an OpenAI-compatible server means adding another class with the same method.
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Protocol

from studio_worker.ai.settings import AISettings


class AIProviderError(RuntimeError):
    """The provider could not produce a response (network, timeout, server error)."""


@dataclass(frozen=True)
class Generation:
    data: Any  # parsed JSON, not yet validated
    model: str
    duration_ms: int
    prompt_tokens: int | None
    completion_tokens: int | None


class LLMProvider(Protocol):
    name: str
    model: str

    def generate_json(
        self, *, system: str, user: str, schema: dict[str, Any], attempt: int = 0
    ) -> Generation: ...


BASE_SEED = 7


class OllamaProvider:
    name = "ollama"

    def __init__(self, settings: AISettings) -> None:
        self.model = settings.model
        self._settings = settings

    def parameters(self) -> dict[str, Any]:
        return {
            "temperature": self._settings.temperature,
            "num_ctx": self._settings.context_tokens,
            "seed": BASE_SEED,
        }

    def generate_json(
        self, *, system: str, user: str, schema: dict[str, Any], attempt: int = 0
    ) -> Generation:
        # The first attempt stays reproducible; retries change the seed, because the same
        # prompt with the same seed returns the same invalid answer again.
        options = {**self.parameters(), "seed": BASE_SEED + attempt}
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "stream": False,
            "think": False,
            "format": schema,
            "options": options,
        }
        request = urllib.request.Request(  # noqa: S310 - http(s) origin validated in AISettings
            f"{self._settings.base_url}/api/chat",
            data=json.dumps(body).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        started = time.monotonic()
        try:
            timeout = self._settings.request_timeout_seconds
            # Scheme is restricted to http(s) by AISettings, so no file: or custom schemes.
            with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310
                payload = json.loads(response.read().decode("utf-8"))
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
            raise AIProviderError(f"ollama request failed: {type(error).__name__}") from error
        content = payload.get("message", {}).get("content", "")
        try:
            data = json.loads(content)
        except json.JSONDecodeError:
            data = None  # malformed output is handled by the caller's retry logic
        return Generation(
            data=data,
            model=str(payload.get("model") or self.model),
            duration_ms=int((time.monotonic() - started) * 1000),
            prompt_tokens=payload.get("prompt_eval_count"),
            completion_tokens=payload.get("eval_count"),
        )
