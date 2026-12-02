"""Structured logs and Sentry for every worker process.

Follows the agents-md Sentry baseline (boilerplate/sentry/README.md), adapted to Python:
no PII (`data_collection` off for user data), no tracing, no local variables in stack
traces, sanitized events and logs, and
operational metadata only (IDs, stage names, error codes). Transcripts, file contents
and credentials never belong in a log message.

Logs always go to stdout as JSON (one object per line, read by `docker logs`). When
`SENTRY_DSN` is set, the same records are sent as Sentry structured logs, and ERROR
records and uncaught exceptions become Sentry issues.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import sentry_sdk
from sentry_sdk.integrations.logging import LoggingIntegration
from sentry_sdk.types import Event, Hint, Log

# Fields copied from `extra=` into JSON logs and Sentry log attributes.
LOG_FIELDS = (
    "component",
    "worker_id",
    "recording_id",
    "stage",
    "attempt",
    "code",
    "status",
    "reasons",
    "count",
    "resource",
    "held_by",
    "expires_at",
    "error",
    # Retention pass totals.
    "abandoned_uploads",
    "deleted_objects",
    "deleted_bytes",
    "aborted_multipart",
    "removed_workspaces",
    "reset_recordings",
    "errors",
)
# Environment variables whose values are scrubbed from every event and log.
SECRET_VARIABLES = (
    "S3_SECRET_ACCESS_KEY",
    "S3_ACCESS_KEY_ID",
    "SENTRY_DSN",
    "METRICS_TOKEN",
    "TUSD_HOOK_SECRET",
    "CF_ACCESS_AUD",
    "SCHEDULER_TOKEN",
)
_SENSITIVE_KEY = re.compile(
    r"(?i)secret|token|password|passwd|authorization|cookie|api[_-]?key|dsn"
)
_REDACTED = "[redacted]"
_IP_HEADER_TERMS = ["forwarded", "-ip", "remote-", "via", "-user"]
_MAX_BODY = 4000


@dataclass(frozen=True)
class ObservabilityConfig:
    dsn: str | None = field(repr=False)
    environment: str
    release: str | None
    log_level: int
    secrets: tuple[str, ...] = field(repr=False, default=())

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> ObservabilityConfig:
        source = os.environ if env is None else env
        level_name = (source.get("LOG_LEVEL") or "INFO").upper()
        level = logging.getLevelName(level_name)
        if not isinstance(level, int):
            raise ValueError(f"LOG_LEVEL {level_name!r} is not a logging level")
        # Short values are not scrubbed: they would match ordinary text.
        secrets = tuple(
            value for name in SECRET_VARIABLES if len(value := source.get(name, "")) >= 8
        )
        return cls(
            dsn=(source.get("SENTRY_DSN") or "").strip() or None,
            environment=source.get("SENTRY_ENVIRONMENT") or "development",
            release=source.get("STUDIO_RELEASE") or None,
            log_level=level,
            secrets=secrets,
        )


def redact(value: Any, secrets: tuple[str, ...]) -> Any:
    """Replace secret values anywhere inside strings, lists and dicts."""
    if isinstance(value, str):
        for secret in secrets:
            value = value.replace(secret, _REDACTED)
        return value
    if isinstance(value, list):
        return [redact(item, secrets) for item in value]
    if isinstance(value, tuple):
        return tuple(redact(item, secrets) for item in value)
    if isinstance(value, dict):
        return {key: redact(item, secrets) for key, item in value.items()}
    return value


def sanitize_event(event: Event, secrets: tuple[str, ...]) -> Event:
    for key in ("user", "request", "extra", "breadcrumbs"):
        event.pop(key, None)  # type: ignore[misc]
    for exception in event.get("exception", {}).get("values", []):
        for frame in exception.get("stacktrace", {}).get("frames", []):
            frame.pop("vars", None)
    cleaned: Event = redact(event, secrets)
    return cleaned


def sanitize_log(log: Log, secrets: tuple[str, ...]) -> Log | None:
    log["body"] = redact(log["body"], secrets)[:_MAX_BODY]
    log["attributes"] = {
        key: redact(value, secrets)
        for key, value in log["attributes"].items()
        if not _SENSITIVE_KEY.search(key)
    }
    return log


class JsonFormatter(logging.Formatter):
    def __init__(self, secrets: tuple[str, ...]) -> None:
        super().__init__()
        self._secrets = secrets

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "time": datetime.fromtimestamp(record.created, UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": record.getMessage(),
        }
        for name in LOG_FIELDS:
            if name in record.__dict__:
                payload[name] = record.__dict__[name]
        if record.exc_info and record.exc_info[0] is not None:
            payload["error"] = record.exc_info[0].__name__
            payload["traceback"] = self.formatException(record.exc_info)
        return json.dumps(redact(payload, self._secrets), ensure_ascii=False, default=str)


def configure_logging(config: ObservabilityConfig) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter(config.secrets))
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(config.log_level)


def init_observability(
    component: str,
    env: Mapping[str, str] | None = None,
    *,
    transport: Any = None,
) -> bool:
    """Configure JSON logging and, when a DSN is set, Sentry. Returns True if Sentry is on.

    `transport` is for tests only; production uses the SDK's HTTP transport.
    """
    config = ObservabilityConfig.from_env(env)
    configure_logging(config)
    if config.dsn is None:
        logging.getLogger("studio_worker").info(
            "sentry disabled (no SENTRY_DSN)", extra={"component": component}
        )
        return False
    secrets = config.secrets

    def before_send(event: Event, _hint: Hint) -> Event | None:
        return sanitize_event(event, secrets)

    def before_send_log(log: Log, _hint: Hint) -> Log | None:
        return sanitize_log(log, secrets)

    options: dict[str, Any] = {}
    if transport is not None:
        options["transport"] = transport
    sentry_sdk.init(
        dsn=config.dsn,
        environment=config.environment,
        release=config.release,
        # Conservative collection (send_default_pii=False equivalent; that option is deprecated).
        data_collection={
            "user_info": False,
            "http_bodies": [],
            "cookies": {"mode": "off"},
            "http_headers": {"request": {"mode": "denylist", "terms": _IP_HEADER_TERMS}},
            "url_query_params": {"mode": "denylist", "terms": _IP_HEADER_TERMS},
            "database_query_data": False,
            "queues": False,
            "gen_ai": {"inputs": False, "outputs": False},
            "graphql": {"document": False, "variables": False},
        },
        traces_sample_rate=0,
        include_local_variables=False,
        max_breadcrumbs=0,
        before_send=before_send,
        before_send_log=before_send_log,
        integrations=[
            LoggingIntegration(
                capture_sentry_logs=True,
                sentry_logs_level=logging.INFO,
                level=None,
                event_level=logging.ERROR,
            )
        ],
        **options,
    )
    sentry_sdk.set_tag("component", component)
    return True


def shutdown_observability(timeout: float = 5.0) -> None:
    """Send buffered events and logs before the process exits."""
    sentry_sdk.flush(timeout=timeout)
