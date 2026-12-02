from __future__ import annotations

import io
import json
import logging
import sqlite3
import threading
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

from studio_worker.runtime.scheduler import LeaseResult, SchedulerClient, SchedulerSettings
from studio_worker.runtime.settings import SettingsError
from studio_worker.runtime.worker import Worker
from tests.jobs.conftest import add_recording, stage_status
from tests.runtime.test_worker import ROOMY, _attempt, _settings, _sleep_command, _write_marker

TOKEN = "t" * 40
LEASE = "3f1c9a52-7d1e-4a7b-9f0e-2c6d5b8a1e44"
ENV = {
    "SCHEDULER_URL": "http://watcher-scheduler:4070/",
    "SCHEDULER_SERVICE_ID": "bastlirna-studio",
    "SCHEDULER_LEASE_RESOURCE": "HEAVY_LOCAL_MODEL",
    "SCHEDULER_TOKEN": TOKEN,
}


# --- settings ---------------------------------------------------------------------------


def test_disabled_without_url() -> None:
    assert SchedulerSettings.from_env({}) is None


def test_reads_settings_and_hides_the_token() -> None:
    settings = SchedulerSettings.from_env(ENV)

    assert settings is not None
    assert settings.url == "http://watcher-scheduler:4070"
    assert settings.ttl_seconds == 300
    assert settings.renew_seconds == 100
    assert TOKEN not in repr(settings)


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("SCHEDULER_URL", "ftp://scheduler"),
        ("SCHEDULER_SERVICE_ID", "../admin"),
        # The scheduler answers these with 401 before it looks at the token.
        ("SCHEDULER_SERVICE_ID", "Bastlirna-Studio"),
        ("SCHEDULER_SERVICE_ID", "bastlirna_studio"),
        ("SCHEDULER_LEASE_RESOURCE", "1HEAVY"),
        ("SCHEDULER_LEASE_RESOURCE", ""),
        ("SCHEDULER_TOKEN", "short"),
        ("SCHEDULER_LEASE_TTL_SECONDS", "5"),
    ],
)
def test_refuses_incomplete_settings(name: str, value: str) -> None:
    with pytest.raises(SettingsError):
        SchedulerSettings.from_env({**ENV, name: value})


# --- client -----------------------------------------------------------------------------


class _Response(io.BytesIO):
    def __enter__(self) -> _Response:
        return self

    def __exit__(self, *_args: object) -> None:
        self.close()


@dataclass
class FakeHTTP:
    """Answers lease routes from a queue and records what was sent."""

    answers: list[Any]
    sent: list[tuple[str, dict[str, Any], dict[str, str]]]

    def __call__(self, request: urllib.request.Request, timeout: float) -> _Response:
        assert timeout > 0
        body = json.loads(request.data or b"{}")  # type: ignore[arg-type]
        self.sent.append((request.full_url, body, dict(request.header_items())))
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return _Response(json.dumps(answer).encode())


def _client(*answers: Any) -> tuple[SchedulerClient, FakeHTTP]:
    settings = SchedulerSettings.from_env(ENV)
    assert settings is not None
    http = FakeHTTP(list(answers), [])
    return SchedulerClient(settings, opener=http), http


def _http_error(status: int) -> urllib.error.HTTPError:
    return urllib.error.HTTPError("http://x", status, "x", {}, None)  # type: ignore[arg-type]


def test_acquire_grants_and_sends_the_bearer_token() -> None:
    client, http = _client({"granted": True, "leaseId": LEASE, "expiresAt": "2026-12-01T12:00:00Z"})

    result = client.acquire("bastlirna-studio worker-1")

    assert result == LeaseResult(granted=True, lease_id=LEASE, expires_at="2026-12-01T12:00:00Z")
    url, body, headers = http.sent[0]
    assert url == (
        "http://watcher-scheduler:4070/v1/services/bastlirna-studio/leases/HEAVY_LOCAL_MODEL"
    )
    assert body == {"holder": "bastlirna-studio-worker-1", "ttlSeconds": 300}
    assert headers["Authorization"] == f"Bearer {TOKEN}"


def test_acquire_reports_who_holds_the_resource() -> None:
    client, _http = _client(
        {
            "granted": False,
            "heldBy": {
                "serviceId": "news-bot",
                "holder": "ollama",
                "expiresAt": "2026-12-01T12:05Z",
            },
        }
    )

    result = client.acquire("x")

    assert not result.granted
    assert result.code == "scheduler_busy"
    assert result.held_by == "news-bot/ollama"


@pytest.mark.parametrize(
    "failure", [urllib.error.URLError("down"), TimeoutError(), _http_error(503)]
)
def test_acquire_fails_closed_when_the_scheduler_is_away(failure: BaseException) -> None:
    client, _http = _client(failure)

    assert client.acquire("x") == LeaseResult(granted=False, code="scheduler_unavailable")


def test_acquire_logs_configuration_errors_without_the_token(
    caplog: pytest.LogCaptureFixture,
) -> None:
    client, _http = _client(_http_error(401))

    assert client.acquire("x").code == "scheduler_unavailable"
    assert "refused" in caplog.text
    assert TOKEN not in caplog.text


def test_renew_distinguishes_lost_from_unanswered() -> None:
    client, http = _client(
        {"renewed": True}, {"renewed": False}, urllib.error.URLError("down"), _http_error(409)
    )

    assert client.renew(LEASE) is True
    assert client.renew(LEASE) is False
    assert client.renew(LEASE) is None
    assert client.renew(LEASE) is False
    assert http.sent[0][0].endswith("/leases/HEAVY_LOCAL_MODEL/renew")
    assert http.sent[0][1] == {"leaseId": LEASE, "ttlSeconds": 300}


def test_release_is_best_effort() -> None:
    client, http = _client(urllib.error.URLError("down"))

    client.release(LEASE)

    assert http.sent[0][0].endswith("/release")


# --- worker integration -----------------------------------------------------------------


@dataclass(frozen=True)
class _FastSettings(SchedulerSettings):
    @property
    def renew_seconds(self) -> float:
        return 0.2


class FakeScheduler(SchedulerClient):
    def __init__(self, grants: list[LeaseResult], renewals: list[bool | None] | None = None):
        super().__init__(
            _FastSettings(url="http://s", service_id="studio", resource="HEAVY", token=TOKEN)
        )
        self.grants = grants
        self.renewals = renewals or []
        self.acquired = 0
        self.released: list[str] = []

    def acquire(self, holder: str) -> LeaseResult:
        self.acquired += 1
        return self.grants.pop(0) if self.grants else LeaseResult(granted=True, lease_id=LEASE)

    def renew(self, lease_id: str) -> bool | None:
        return self.renewals.pop(0) if self.renewals else True

    def release(self, lease_id: str) -> None:
        self.released.append(lease_id)


def _worker_reasons(conn: sqlite3.Connection) -> list[str]:
    row = conn.execute("SELECT reasons_json FROM worker_status").fetchone()
    return list(json.loads(row[0])) if row else []


def test_does_not_ask_the_scheduler_without_queued_work(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    scheduler = FakeScheduler([])
    worker = Worker(_settings(db_path, tmp_path), stages={}, probes=ROOMY, scheduler=scheduler)

    assert worker.run_once(conn, threading.Event()) is False
    assert scheduler.acquired == 0


def test_busy_resource_keeps_the_stage_queued_and_tells_the_ui(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger="studio_worker")
    _recording, stages = add_recording(conn, ["ingest"])
    busy = LeaseResult(granted=False, code="scheduler_busy", held_by="news-bot/ollama")
    scheduler = FakeScheduler([busy, busy])
    worker = Worker(
        _settings(db_path, tmp_path),
        stages={"ingest": _write_marker},
        probes=ROOMY,
        scheduler=scheduler,
    )

    assert worker.run_once(conn, threading.Event()) is False
    assert worker.run_once(conn, threading.Event()) is False

    assert stage_status(conn, stages["ingest"]) == "pending"
    assert _worker_reasons(conn) == ["scheduler_busy"]
    # Logged once per holder, not on every poll.
    assert caplog.text.count("resource held by another job") == 1
    waiting = [r for r in caplog.records if "held by another job" in r.getMessage()]
    assert getattr(waiting[0], "held_by", None) == "news-bot/ollama"


def test_runs_under_a_lease_and_releases_it(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    _recording, stages = add_recording(conn, ["ingest"])
    scheduler = FakeScheduler([])
    worker = Worker(
        _settings(db_path, tmp_path),
        stages={"ingest": _write_marker},
        probes=ROOMY,
        scheduler=scheduler,
    )

    assert worker.run_once(conn, threading.Event()) is True

    assert stage_status(conn, stages["ingest"]) == "succeeded"
    assert scheduler.released == [LEASE]
    assert _worker_reasons(conn) == []


def test_lost_lease_returns_the_stage_without_using_an_attempt(
    conn: sqlite3.Connection, db_path: Path, tmp_path: Path
) -> None:
    _recording, stages = add_recording(conn, ["probe"], max_attempts=1)
    scheduler = FakeScheduler([], renewals=[False])
    worker = Worker(
        _settings(db_path, tmp_path),
        stages={"probe": _sleep_command},
        probes=ROOMY,
        scheduler=scheduler,
    )

    assert worker.run_once(conn, threading.Event()) is True

    assert stage_status(conn, stages["probe"]) == "pending"
    assert _attempt(conn, stages["probe"]) == 0
    assert scheduler.released == [LEASE]
    event = conn.execute(
        "SELECT message FROM recording_events WHERE message LIKE 'released%' ORDER BY rowid DESC"
    ).fetchone()
    assert event is not None and "scheduler" in event[0]
