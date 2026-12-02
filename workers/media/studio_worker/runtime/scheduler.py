"""Exclusive resource lease from the shared host scheduler (watcher-agents `apps/scheduler`).

Media stages (Whisper, the local LLM, FFmpeg renders) are heavy. Other applications on the
same host take the same named resource through that scheduler, so with a lease Studio
never starts a stage while another heavy job runs, and the others wait for Studio.

The API is cooperative and non-blocking: `POST /v1/services/<id>/leases/<resource>` either
grants a lease with a TTL or says who holds the resource. The holder renews every third of
the TTL; `renewed: false` means the lease was lost (expired or force-released by an
operator) and the work must stop. A crashed worker frees the resource when the TTL runs out.

Disabled unless `SCHEDULER_URL` is set. The token is read from the environment only, sent
as a bearer header and never logged.
"""

from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote, urlsplit

from studio_worker.runtime.settings import SettingsError

log = logging.getLogger("studio_worker")

# The scheduler's own formats (watcher-agents apps/scheduler): a service ID outside its route
# pattern is answered with 401 before the token is even checked, a holder with other
# characters with 400.
_SERVICE_ID = re.compile(r"^[a-z][a-z0-9-]{0,62}$")
_RESOURCE = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,99}$")
_HOLDER_INVALID = re.compile(r"[^A-Za-z0-9._:/+-]")
_LEASE_ID = re.compile(r"^[0-9a-fA-F-]{8,64}$")
_MIN_TTL, _MAX_TTL = 30, 21600


@dataclass(frozen=True)
class SchedulerSettings:
    url: str
    service_id: str
    resource: str
    token: str = field(repr=False)
    ttl_seconds: int = 300
    timeout_seconds: float = 10

    @property
    def renew_seconds(self) -> float:
        """Renew every third of the TTL, as the scheduler expects."""
        return max(5.0, self.ttl_seconds / 3)

    @classmethod
    def from_env(cls, source: Mapping[str, str]) -> SchedulerSettings | None:
        url = (source.get("SCHEDULER_URL") or "").strip().rstrip("/")
        if not url:
            return None
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.netloc or parts.query:
            raise SettingsError("SCHEDULER_URL must be an http(s) origin")
        service_id = source.get("SCHEDULER_SERVICE_ID", "")
        resource = source.get("SCHEDULER_LEASE_RESOURCE", "")
        token = source.get("SCHEDULER_TOKEN", "")
        if not _SERVICE_ID.match(service_id):
            raise SettingsError(
                "SCHEDULER_SERVICE_ID must be lowercase letters, digits and hyphens, "
                "starting with a letter (the scheduler's identity id)"
            )
        if not _RESOURCE.match(resource):
            raise SettingsError(
                "SCHEDULER_LEASE_RESOURCE must start with a letter and use letters, digits, "
                "'_', '.' or '-'"
            )
        if len(token) < 32:
            raise SettingsError("SCHEDULER_TOKEN (32+ characters) is required with SCHEDULER_URL")
        raw_ttl = source.get("SCHEDULER_LEASE_TTL_SECONDS") or "300"
        try:
            ttl = int(raw_ttl)
        except ValueError as error:
            raise SettingsError("SCHEDULER_LEASE_TTL_SECONDS must be a whole number") from error
        if not _MIN_TTL <= ttl <= _MAX_TTL:
            raise SettingsError(
                f"SCHEDULER_LEASE_TTL_SECONDS must be between {_MIN_TTL} and {_MAX_TTL}"
            )
        return cls(url=url, service_id=service_id, resource=resource, token=token, ttl_seconds=ttl)


@dataclass(frozen=True)
class LeaseResult:
    granted: bool
    lease_id: str | None = None
    # Admission code for the UI when not granted: scheduler_busy or scheduler_unavailable.
    code: str | None = None
    # Who holds the resource, for the log: "<service>/<holder>".
    held_by: str | None = None
    expires_at: str | None = None


class _HTTPStatusError(RuntimeError):
    def __init__(self, status: int) -> None:
        super().__init__(f"HTTP {status}")
        self.status = status


Opener = Callable[..., Any]


class SchedulerClient:
    """Thin client for the lease routes; every call is bounded by a timeout."""

    def __init__(self, settings: SchedulerSettings, opener: Opener | None = None) -> None:
        self.settings = settings
        self._open: Opener = opener or urllib.request.urlopen
        self._base = (
            f"{settings.url}/v1/services/{quote(settings.service_id, safe='')}"
            f"/leases/{quote(settings.resource, safe='')}"
        )

    def _post(self, suffix: str, body: dict[str, Any]) -> dict[str, Any]:
        request = urllib.request.Request(  # noqa: S310 - http(s) origin validated in settings
            self._base + suffix,
            data=json.dumps(body).encode("utf-8"),
            method="POST",
            headers={
                "authorization": f"Bearer {self.settings.token}",
                "content-type": "application/json",
                "accept": "application/json",
            },
        )
        try:
            with self._open(request, timeout=self.settings.timeout_seconds) as response:
                payload = json.loads(response.read(64 * 1024) or b"{}")
        except urllib.error.HTTPError as error:
            raise _HTTPStatusError(error.code) from None
        if not isinstance(payload, dict):
            raise ValueError("scheduler answered with a non-object")
        return payload

    def acquire(self, holder: str) -> LeaseResult:
        """Try once to take the resource; never waits."""
        holder = _HOLDER_INVALID.sub("-", holder)[:200] or self.settings.service_id
        fields = {"resource": self.settings.resource}
        try:
            payload = self._post("", {"holder": holder, "ttlSeconds": self.settings.ttl_seconds})
        except _HTTPStatusError as error:
            # 401 wrong credential, 409 resource not granted to this service: configuration.
            level = logging.ERROR if error.status in (400, 401, 403, 404, 409) else logging.WARNING
            log.log(
                level,
                "scheduler refused the lease request",
                extra={**fields, "status": error.status},
            )
            return LeaseResult(granted=False, code="scheduler_unavailable")
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
            log.warning("scheduler unreachable", extra={**fields, "error": type(error).__name__})
            return LeaseResult(granted=False, code="scheduler_unavailable")
        lease_id = payload.get("leaseId")
        if (
            payload.get("granted") is True
            and isinstance(lease_id, str)
            and _LEASE_ID.match(lease_id)
        ):
            return LeaseResult(
                granted=True, lease_id=lease_id, expires_at=str(payload.get("expiresAt") or "")
            )
        held = payload.get("heldBy")
        held_by = None
        expires = None
        if isinstance(held, dict):
            held_by = f"{held.get('serviceId', '?')}/{held.get('holder', '?')}"[:200]
            expires = str(held.get("expiresAt") or "") or None
        return LeaseResult(
            granted=False, code="scheduler_busy", held_by=held_by, expires_at=expires
        )

    def renew(self, lease_id: str) -> bool | None:
        """True renewed, False lost (stop the work), None when the scheduler did not answer."""
        fields = {"resource": self.settings.resource}
        try:
            payload = self._post(
                "/renew", {"leaseId": lease_id, "ttlSeconds": self.settings.ttl_seconds}
            )
        except _HTTPStatusError as error:
            if error.status in (401, 403, 409):
                log.error("scheduler refused the renewal", extra={**fields, "status": error.status})
                return False
            log.warning(
                "scheduler renewal failed, retrying", extra={**fields, "status": error.status}
            )
            return None
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as error:
            # A transient failure retries at the next interval; only an explicit refusal stops.
            log.warning(
                "scheduler renewal failed, retrying",
                extra={**fields, "error": type(error).__name__},
            )
            return None
        return payload.get("renewed") is True

    def release(self, lease_id: str) -> None:
        """Best effort and idempotent; an unreleased lease expires with its TTL."""
        try:
            self._post("/release", {"leaseId": lease_id})
        except (
            _HTTPStatusError,
            urllib.error.URLError,
            TimeoutError,
            OSError,
            ValueError,
        ) as error:
            log.warning(
                "scheduler lease not released, it expires with its TTL",
                extra={"resource": self.settings.resource, "error": type(error).__name__},
            )
