"""Ollama client against a local fake server; edit plan pauses; automatic gate; review approval."""

from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, ClassVar

import pytest

from studio_worker.ai.provider import AIProviderError, OllamaProvider, extract_json
from studio_worker.ai.schemas import ChunkAnalysis, json_schema
from studio_worker.ai.settings import AISettings, AISettingsError
from studio_worker.jobs.queue import InvalidTransitionError, approve_review
from studio_worker.pipeline.edit_plan import pause_cuts
from studio_worker.pipeline.gate import automatic_review_blockers
from tests.jobs.conftest import add_recording, recording_status, stage_status


class _Handler(BaseHTTPRequestHandler):
    reply: ClassVar[dict[str, Any]] = {}
    received: ClassVar[list[dict[str, Any]]] = []

    def do_POST(self) -> None:
        length = int(self.headers["Content-Length"])
        type(self).received.append({"path": self.path, "body": json.loads(self.rfile.read(length))})
        payload = json.dumps(type(self).reply).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *_args: Any) -> None:
        pass


@pytest.fixture
def ollama() -> Iterator[str]:
    server = HTTPServer(("127.0.0.1", 0), _Handler)
    _Handler.received = []
    # A short poll interval: shutdown() otherwise waits up to the default 0.5 s per test.
    thread = threading.Thread(
        target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True
    )
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()
    server.server_close()
    thread.join(timeout=5)


def _settings(url: str) -> AISettings:
    settings = AISettings.from_env(
        {"AI_PROVIDER": "ollama", "OLLAMA_BASE_URL": url, "AI_MODEL": "qwen3.5:4b"}
    )
    assert settings is not None
    return settings


def test_ollama_request_uses_schema_without_thinking_or_streaming(ollama: str) -> None:
    _Handler.reply = {
        "model": "qwen3.5:4b",
        "message": {"content": '{"ok": true}'},
        "prompt_eval_count": 12,
        "eval_count": 3,
    }
    provider = OllamaProvider(_settings(ollama))

    generation = provider.generate_json(system="sys", user="usr", schema=json_schema(ChunkAnalysis))

    body = _Handler.received[0]["body"]
    assert _Handler.received[0]["path"] == "/api/chat"
    assert (body["stream"], body["think"], body["model"]) == (False, False, "qwen3.5:4b")
    assert body["format"]["properties"]["candidates"]
    assert body["options"]["num_ctx"] == 8192
    assert [m["role"] for m in body["messages"]] == ["system", "user"]
    assert generation.data == {"ok": True}
    assert (generation.prompt_tokens, generation.completion_tokens) == (12, 3)
    assert body["options"]["seed"] == 7


def test_schema_is_grounded_in_the_prompt(ollama: str) -> None:
    _Handler.reply = {"message": {"content": '{"ok": true}'}}
    schema = {"type": "object", "properties": {"ok": {"type": "boolean"}}, "required": ["ok"]}

    OllamaProvider(_settings(ollama)).generate_json(system="rules", user="data", schema=schema)

    body = _Handler.received[-1]["body"]
    assert json.dumps(schema) in body["messages"][0]["content"]
    assert body["messages"][1]["content"] == "data"


def test_thinking_can_be_enabled_explicitly(ollama: str) -> None:
    _Handler.reply = {"message": {"content": "{}"}}
    settings = AISettings.from_env(
        {"AI_PROVIDER": "ollama", "OLLAMA_BASE_URL": ollama, "AI_THINK": "true"}
    )
    assert settings is not None
    provider = OllamaProvider(settings)

    provider.generate_json(system="", user="", schema={})

    assert _Handler.received[-1]["body"]["think"] is True
    assert provider.parameters()["think"] is True


@pytest.mark.parametrize(
    ("message", "reason", "done", "problem"),
    [
        ({"content": "", "thinking": "private reasoning"}, "stop", True, "empty content"),
        ({"content": "not JSON"}, "stop", True, "not JSON"),
        ({"content": None}, "stop", True, "invalid content type"),
        ({"content": '{"ok": true}'}, "length", True, "output token limit reached"),
        ({"content": '{"ok": true}'}, "stop", False, "incomplete response"),
    ],
)
def test_output_failures_have_safe_diagnostics(
    ollama: str, message: dict[str, Any], reason: str, done: bool, problem: str
) -> None:
    _Handler.reply = {"message": message, "done_reason": reason, "done": done}

    generation = OllamaProvider(_settings(ollama)).generate_json(system="", user="", schema={})

    assert generation.data is None
    assert generation.problem == problem
    expected = {
        "done_reason": reason,
        "content_chars": len(message["content"]) if isinstance(message["content"], str) else 0,
        "thinking_chars": 17 if "thinking" in message else 0,
    }
    if problem == "not JSON":
        expected["content_shape"] = "none"
    assert generation.diagnostics == expected
    assert "private reasoning" not in json.dumps(generation.diagnostics)


def test_failure_diagnostics_reach_editorial_provenance(ollama: str) -> None:
    from studio_worker.ai.editorial import run_editorial
    from tests.ai.test_editorial import _inputs

    _Handler.reply = {
        "message": {"content": "", "thinking": "private reasoning"},
        "done": True,
        "done_reason": "length",
    }
    provider = OllamaProvider(_settings(ollama))

    result = run_editorial(_inputs(chunk_chars=100_000, max_retries=0), provider)

    assert result.requests[0]["problems"] == ["output token limit reached"]
    assert result.requests[0]["diagnostics"] == {
        "done_reason": "length",
        "content_chars": 0,
        "thinking_chars": 17,
    }
    assert "private reasoning" not in json.dumps(result.provenance(provider, provider.parameters()))


def test_unknown_done_reason_is_not_recorded_verbatim(ollama: str) -> None:
    _Handler.reply = {"message": {"content": "{}"}, "done_reason": "private text"}

    generation = OllamaProvider(_settings(ollama)).generate_json(system="", user="", schema={})

    assert generation.diagnostics["done_reason"] == "other"


def test_ollama_retries_change_the_seed(ollama: str) -> None:
    _Handler.reply = {"model": "qwen3.5:4b", "message": {"content": "{}"}}
    provider = OllamaProvider(_settings(ollama))

    provider.generate_json(system="", user="", schema={}, attempt=2)

    assert _Handler.received[-1]["body"]["options"]["seed"] == 9
    assert provider.parameters()["seed"] == 7


def test_malformed_content_is_returned_as_none(ollama: str) -> None:
    _Handler.reply = {"message": {"content": "not json"}}

    assert (
        OllamaProvider(_settings(ollama)).generate_json(system="", user="", schema={}).data is None
    )


@pytest.mark.parametrize(
    ("content", "shape"),
    [
        ('{"ok": true}', "json"),
        ('```json\n{"ok": true}\n```', "fenced"),
        ('Here is the analysis:\n```\n{"ok": true}\n```\nDone.', "fenced"),
        ('Sure, the answer {not this} is: {"ok": true} as requested.', "embedded"),
        ('<think>\n\n</think>\n\n{"ok": true}', "think_tag"),
    ],
)
def test_json_is_extracted_when_the_model_ignores_format(content: str, shape: str) -> None:
    assert extract_json(content) == ({"ok": True}, shape)


def test_thinking_braces_are_never_parsed_as_the_answer() -> None:
    assert extract_json('<think>{"ok": true}</think> no answer') == (None, "none")


def test_wrapped_answer_reaches_the_caller_with_its_shape(ollama: str) -> None:
    _Handler.reply = {"message": {"content": '```json\n{"ok": true}\n```'}, "done_reason": "stop"}

    generation = OllamaProvider(_settings(ollama)).generate_json(system="", user="", schema={})

    assert (generation.data, generation.problem) == ({"ok": True}, None)
    assert generation.diagnostics["content_shape"] == "fenced"


def test_unreachable_ollama_raises_a_provider_error() -> None:
    provider = OllamaProvider(_settings("http://127.0.0.1:9"))

    with pytest.raises(AIProviderError):
        provider.generate_json(system="", user="", schema={})


@pytest.mark.parametrize(
    "env",
    [
        {"AI_PROVIDER": "ollama", "OLLAMA_BASE_URL": "http://x:1", "AI_THINK": "yes"},
        {"AI_PROVIDER": "anthropic", "OLLAMA_BASE_URL": "http://x:1"},
        {"AI_PROVIDER": "ollama", "OLLAMA_BASE_URL": "file:///etc/passwd"},
        {"AI_PROVIDER": "ollama", "OLLAMA_BASE_URL": "http://ollama:11434/api"},
        {"AI_PROVIDER": "ollama", "OLLAMA_BASE_URL": "http://ollama:11434", "AI_MAX_RETRIES": "9"},
    ],
)
def test_invalid_ai_settings_are_rejected(env: dict[str, str]) -> None:
    with pytest.raises(AISettingsError):
        AISettings.from_env(env)


def test_ai_is_off_without_a_provider() -> None:
    assert AISettings.from_env({}) is None


def test_long_pauses_are_shortened_outside_ai_cuts() -> None:
    words = [
        {"start": 0.0, "end": 1.0}, {"start": 1.2, "end": 2.0},  # short gap: kept
        {"start": 5.0, "end": 6.0},  # 3 s pause: shortened
        {"start": 20.0, "end": 21.0},  # pause inside an AI trim: left to the trim
    ]  # fmt: skip

    assert pause_cuts(words, protected=[(10.0, 25.0)]) == [(2.12, 4.88)]


def _write(workspace: Path, name: str, data: Any) -> None:
    (workspace / "work").mkdir(parents=True, exist_ok=True)
    (workspace / "work" / name).write_text(json.dumps(data))


def test_gate_blocks_on_ai_review_and_weak_sync(tmp_path: Path) -> None:
    assert automatic_review_blockers(tmp_path) == []
    _write(
        tmp_path,
        "ai.json",
        {"review_required": True, "review_reasons": ["no usable clip candidates"]},
    )
    _write(
        tmp_path,
        "sync.json",
        {"sources": {"camera": {"confidence": "high"}, "screen": {"confidence": "none"}}},
    )

    assert automatic_review_blockers(tmp_path) == [
        "AI: no usable clip candidates",
        "screen synchronization confidence is none",
    ]


def test_approve_review_continues_processing(conn: sqlite3.Connection) -> None:
    recording, stages = add_recording(
        conn, ["transcript", "review", "render"], status="AWAITING_REVIEW"
    )
    conn.execute("UPDATE stages SET status = 'succeeded' WHERE id = ?", (stages["transcript"],))

    approve_review(conn, recording_id=recording, actor="tester")

    assert stage_status(conn, stages["review"]) == "succeeded"
    assert recording_status(conn, recording) == "RENDERING"
    with pytest.raises(InvalidTransitionError):
        approve_review(conn, recording_id=recording, actor="tester")
