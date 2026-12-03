"""LLM provider interface and the Ollama implementation.

Providers only turn (system, user, JSON Schema) into parsed JSON. They get no tools, no
shell, no files and no credentials beyond their own endpoint. Adding Anthropic, OpenAI
or an OpenAI-compatible server means adding another class with the same method.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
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
    problem: str | None = None
    diagnostics: dict[str, Any] = field(default_factory=dict)


class LLMProvider(Protocol):
    name: str
    model: str

    def generate_json(
        self, *, system: str, user: str, schema: dict[str, Any], attempt: int = 0
    ) -> Generation: ...


BASE_SEED = 7

_THINK_BLOCK = re.compile(r"^\s*<think>.*?</think>", re.DOTALL)
_FENCE = re.compile(r"```(?:json|JSON)?[ \t]*\n?(.*?)```", re.DOTALL)
_DECODER = json.JSONDecoder()


def extract_json(content: str) -> tuple[Any, str]:
    """Parse the answer and report its shape as a fixed code.

    `format` should make the content bare JSON, but some model/server combinations
    (Qwen3.5 with `think=false` on Ollama) ignore it and answer in a Markdown code fence
    or with prose around the object. Shapes: `json`, `think_tag` (a leading empty or
    filled <think> block that is dropped, never parsed), `fenced`, `embedded`, `none`.
    The parsed value is still validated against the schema by the caller.
    """
    shape = "json"
    text = content.strip()
    stripped = _THINK_BLOCK.sub("", text, count=1).strip()
    if stripped != text:
        shape, text = "think_tag", stripped
    try:
        return json.loads(text), shape
    except json.JSONDecodeError:
        pass
    for match in _FENCE.finditer(text):
        try:
            return json.loads(match.group(1)), "fenced"
        except json.JSONDecodeError:
            continue
    for index, char in enumerate(text):
        if char != "{":
            continue
        try:
            value, _end = _DECODER.raw_decode(text, index)
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict):
            return value, "embedded"
    return None, "none"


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
            "think": self._settings.think,
        }

    def generate_json(
        self, *, system: str, user: str, schema: dict[str, Any], attempt: int = 0
    ) -> Generation:
        # The first attempt stays reproducible; retries change the seed, because the same
        # prompt with the same seed returns the same invalid answer again.
        options = {**self.parameters(), "seed": BASE_SEED + attempt}
        think = options.pop("think")
        # `format` constrains decoding, but does not tell the model the requested shape.
        # Ground it in the prompt as well (Ollama structured-output guidance).
        system = f"{system}\n\nRequired response JSON Schema:\n{json.dumps(schema)}"
        body = {
            "model": self.model,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "stream": False,
            "think": think,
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
        if not isinstance(payload, dict) or not isinstance(payload.get("message"), dict):
            raise AIProviderError("ollama returned an invalid response envelope")
        content = payload["message"].get("content", "")
        thinking = payload["message"].get("thinking", "")
        reason = payload.get("done_reason")
        # Only fixed codes and lengths: never persist content or reasoning, including
        # unexpected server strings in done_reason. Thinking is never an answer fallback.
        diagnostics = {
            "done_reason": reason if reason in (None, "stop", "length") else "other",
            "content_chars": len(content) if isinstance(content, str) else 0,
            "thinking_chars": len(thinking) if isinstance(thinking, str) else 0,
        }
        data = None
        problem = None
        if reason == "length":
            problem = "output token limit reached"
        elif payload.get("done") is False:
            problem = "incomplete response"
        elif not isinstance(content, str):
            problem = "invalid content type"
        elif not content.strip():
            problem = "empty content"
        else:
            data, shape = extract_json(content)
            diagnostics["content_shape"] = shape
            if data is None:
                problem = "not JSON"
        return Generation(
            data=data,
            problem=problem,
            diagnostics=diagnostics,
            model=str(payload.get("model") or self.model),
            duration_ms=int((time.monotonic() - started) * 1000),
            prompt_tokens=payload.get("prompt_eval_count"),
            completion_tokens=payload.get("eval_count"),
        )
