"""Sentry and structured logs, tested with an in-memory transport (nothing leaves the host)."""

from __future__ import annotations

import io
import json
import logging
import sqlite3
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
import sentry_sdk
from sentry_sdk.envelope import Envelope
from sentry_sdk.transport import Transport

from studio_worker.observability import (
    JsonFormatter,
    ObservabilityConfig,
    init_observability,
    redact,
)
from studio_worker.runtime.admission import Probes
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import StageContext, StageError
from studio_worker.runtime.worker import Worker
from tests.jobs.conftest import add_recording, conn, db_path  # noqa: F401 - fixtures

SECRET = "s3-secret-value-that-must-not-leak"
ENV = {
    "SENTRY_DSN": "https://public@sentry.example.invalid/1",
    "SENTRY_ENVIRONMENT": "test",
    "S3_SECRET_ACCESS_KEY": SECRET,
    "LOG_LEVEL": "INFO",
}


class CapturingTransport(Transport):
    def __init__(self) -> None:
        super().__init__()
        self.envelopes: list[Envelope] = []

    def capture_envelope(self, envelope: Envelope) -> None:
        self.envelopes.append(envelope)

    def items(self, kind: str) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        for envelope in self.envelopes:
            for item in envelope.items:
                if item.type != kind:
                    continue
                payload = item.payload.json
                if kind == "log" and isinstance(payload, dict) and "items" in payload:
                    found.extend(payload["items"])
                elif isinstance(payload, dict):
                    found.append(payload)
        return found


@pytest.fixture
def sentry() -> Iterator[CapturingTransport]:
    root = logging.getLogger()
    saved = (root.handlers[:], root.level)
    transport = CapturingTransport()
    assert init_observability("test", ENV, transport=transport)
    yield transport
    sentry_sdk.get_client().close()
    sentry_sdk.init()  # back to a disabled client
    root.handlers[:], root.level = saved


def _flush() -> None:
    sentry_sdk.flush(timeout=5)


def test_disabled_without_dsn() -> None:
    root = logging.getLogger()
    saved = (root.handlers[:], root.level)
    try:
        assert init_observability("test", {"LOG_LEVEL": "INFO"}) is False
        assert not sentry_sdk.get_client().is_active()
    finally:
        root.handlers[:], root.level = saved


def test_error_events_are_sanitized(sentry: CapturingTransport) -> None:
    def leak() -> None:
        password = SECRET  # noqa: F841 - must not appear as a local variable
        raise RuntimeError(f"upload failed with key {SECRET}")

    try:
        leak()
    except RuntimeError:
        logging.getLogger("studio_worker").exception("stage crashed", extra={"stage": "probe"})
    _flush()

    events = sentry.items("event")
    assert len(events) == 1
    event = events[0]
    text = json.dumps(event)
    assert SECRET not in text
    assert "[redacted]" in text
    for key in ("user", "request", "extra", "breadcrumbs"):
        assert key not in event
    frames = event["exception"]["values"][0]["stacktrace"]["frames"]
    assert all("vars" not in frame for frame in frames)
    assert event["tags"]["component"] == "test"
    assert event["environment"] == "test"


def test_info_records_become_sentry_logs_with_attributes(sentry: CapturingTransport) -> None:
    logging.getLogger("studio_worker").info(
        f"stage started with {SECRET}",
        extra={"recording_id": "01JDZ8Q6V3W2X4Y5Z6A7B8C9DE", "stage": "probe", "api_token": "x"},
    )
    _flush()

    logs = sentry.items("log")
    assert logs, "no Sentry log was captured"
    entry = next(item for item in logs if "stage started" in item["body"])
    assert SECRET not in entry["body"]
    attributes = entry["attributes"]
    assert attributes["recording_id"]["value"] == "01JDZ8Q6V3W2X4Y5Z6A7B8C9DE"
    assert attributes["stage"]["value"] == "probe"
    assert "api_token" not in attributes
    assert sentry.items("event") == []


def test_permanent_stage_failure_becomes_one_tagged_issue(
    sentry: CapturingTransport,
    conn: sqlite3.Connection,  # noqa: F811
    db_path: Path,  # noqa: F811
    tmp_path: Path,
) -> None:
    recording, _ = add_recording(conn, ["probe"], max_attempts=1)

    def broken(_ctx: StageContext) -> None:
        raise StageError("unsupported_codec", "prores is not supported", retryable=False)

    settings = WorkerSettings(
        worker_id="test", database_path=db_path, workspace_dir=tmp_path / "ws", poll_seconds=5
    )
    roomy = Probes(
        free_disk=lambda _p: 10**12,
        workspace_size=lambda _p: 0,
        available_memory=lambda: 10**10,
        load_per_cpu=lambda: 0.1,
    )
    Worker(settings, stages={"probe": broken}, probes=roomy).run_once(conn, threading.Event())
    _flush()

    events = sentry.items("event")
    assert len(events) == 1
    event = events[0]
    assert event["fingerprint"] == ["stage-failed", "probe", "unsupported_codec"]
    assert event["tags"]["stage"] == "probe"
    assert event["tags"]["recording_id"] == recording
    bodies = [item["body"] for item in sentry.items("log")]
    assert "stage started" in bodies
    assert "stage failed permanently" in bodies


def test_json_formatter_writes_fields_and_redacts() -> None:
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(JsonFormatter((SECRET,)))
    logger = logging.getLogger("json-test")
    logger.handlers[:] = [handler]
    logger.propagate = False
    logger.setLevel(logging.INFO)

    logger.info(f"using {SECRET}", extra={"stage": "audio", "attempt": 2, "unlisted": "x"})
    line = json.loads(stream.getvalue())

    assert line["message"] == "using [redacted]"
    assert (line["level"], line["stage"], line["attempt"]) == ("info", "audio", 2)
    assert "unlisted" not in line


def test_redact_walks_nested_values() -> None:
    value = {"a": [SECRET, ("x", f"pre-{SECRET}")], "b": 3}

    assert redact(value, (SECRET,)) == {"a": ["[redacted]", ("x", "pre-[redacted]")], "b": 3}


def test_short_values_are_not_treated_as_secrets() -> None:
    config = ObservabilityConfig.from_env({"S3_ACCESS_KEY_ID": "abc", "LOG_LEVEL": "debug"})

    assert config.secrets == ()
    assert config.log_level == logging.DEBUG


def test_invalid_log_level_is_rejected() -> None:
    with pytest.raises(ValueError, match="LOG_LEVEL"):
        ObservabilityConfig.from_env({"LOG_LEVEL": "loud"})
