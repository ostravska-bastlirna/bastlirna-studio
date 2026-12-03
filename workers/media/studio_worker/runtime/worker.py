"""The worker loop: admission, claim, execute with heartbeats, record the outcome."""

from __future__ import annotations

import logging
import sqlite3
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any

import sentry_sdk

from studio_worker.jobs.db import connect, require_schema
from studio_worker.jobs.queue import (
    Claim,
    LeaseLostError,
    Progress,
    approve_review,
    claim_next,
    complete,
    fail,
    has_runnable,
    heartbeat,
    mark_cancelled,
    note_review_reason,
    recover_expired,
    release,
)
from studio_worker.jobs.retention import BucketClient, RetentionPolicy, run_retention
from studio_worker.jobs.status import report_worker, touch_worker
from studio_worker.pipeline.gate import automatic_review_blockers
from studio_worker.runtime.admission import Probes, check_admission
from studio_worker.runtime.scheduler import SchedulerClient
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import (
    DEFAULT_STAGES,
    StageCancelledError,
    StageContext,
    StageError,
    StageRegistry,
    StageReviewRequiredError,
)
from studio_worker.runtime.workspace import recording_workspace, remove_recording_workspace

log = logging.getLogger("studio_worker")

_CLEANUP_STATUSES = ("COMPLETED", "CANCELLED")
# How often the worker refreshes its `worker_status` row at most.
_STATUS_SECONDS = 30.0


def _status_stale_seconds(settings: WorkerSettings) -> float:
    """After this long without a report the UI treats the worker as silent."""
    return 3 * max(settings.poll_seconds, settings.heartbeat_seconds, _STATUS_SECONDS)


def _fields(claim: Claim, **more: Any) -> dict[str, Any]:
    """Structured log fields for one stage (IDs and codes only, never content)."""
    return {
        "recording_id": claim.recording_id,
        "stage": claim.name,
        "attempt": claim.attempt,
        **more,
    }


@dataclass
class _Heartbeat:
    """Extends the lease in its own thread and connection, also while Python code runs.

    With a host scheduler it also renews the scheduler lease; when the scheduler takes it
    away (`renew` returns False) the stage is cancelled and goes back to the queue.
    """

    settings: WorkerSettings
    claim: Claim
    stop: threading.Event
    renew: Callable[[], bool | None] | None = None
    renew_seconds: float = 100.0
    cancel: threading.Event = field(default_factory=threading.Event)
    lease_lost: threading.Event = field(default_factory=threading.Event)
    shutdown: threading.Event = field(default_factory=threading.Event)
    yielded: threading.Event = field(default_factory=threading.Event)
    done: threading.Event = field(default_factory=threading.Event)
    _progress: Progress | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def report(self, progress: Progress) -> None:
        with self._lock:
            self._progress = progress

    def run(self) -> None:
        interval = self.settings.heartbeat_seconds
        next_beat = time.monotonic()
        next_renew = time.monotonic() + self.renew_seconds
        conn = connect(self.settings.database_path)
        try:
            # Wake at least every second so shutdown is noticed quickly.
            while not self.done.wait(min(interval, 1.0)):
                if self.stop.is_set() and not self.shutdown.is_set():
                    self.shutdown.set()
                    self.cancel.set()
                if self.renew is not None and time.monotonic() >= next_renew:
                    next_renew = time.monotonic() + self.renew_seconds
                    if self.renew() is False and not self.yielded.is_set():
                        log.warning(
                            "scheduler lease lost, stopping the stage", extra=_fields(self.claim)
                        )
                        self.yielded.set()
                        self.cancel.set()
                if time.monotonic() < next_beat:
                    continue
                next_beat = time.monotonic() + interval
                with self._lock:
                    progress, self._progress = self._progress, None
                try:
                    touch_worker(
                        conn,
                        worker_id=self.settings.worker_id,
                        stale_seconds=_status_stale_seconds(self.settings),
                    )
                except sqlite3.Error:
                    log.warning("worker status not updated", exc_info=True)
                try:
                    if heartbeat(
                        conn,
                        stage_id=self.claim.stage_id,
                        worker_id=self.settings.worker_id,
                        lease_seconds=self.settings.lease_seconds,
                        progress=progress,
                    ):
                        self.cancel.set()
                except LeaseLostError:
                    self.lease_lost.set()
                    self.cancel.set()
                    return
        finally:
            conn.close()


class Worker:
    def __init__(
        self,
        settings: WorkerSettings,
        *,
        stages: StageRegistry = DEFAULT_STAGES,
        probes: Probes | None = None,
        scheduler: SchedulerClient | None = None,
        bucket: tuple[BucketClient, str] | None = None,
    ) -> None:
        self.settings = settings
        self.bucket = bucket
        # First pass right after start, then every retention_interval_seconds while idle.
        self._retention_due = 0.0
        self.stages = stages
        self.probes = probes
        self.scheduler = scheduler
        self._busy_holder: str | None = None
        self._blocked_reasons: tuple[str, ...] = ()
        self._reported_codes: tuple[str, ...] | None = None
        self._reported_at = 0.0

    def run(self, stop: threading.Event) -> None:
        conn = connect(self.settings.database_path)
        try:
            require_schema(conn)
            log.info("worker started", extra={"worker_id": self.settings.worker_id})
            while not stop.is_set():
                if not self.run_once(conn, stop):
                    self.maybe_run_retention(conn)
                    stop.wait(self.settings.poll_seconds)
            log.info("worker stopped", extra={"worker_id": self.settings.worker_id})
        finally:
            conn.close()

    def run_once(self, conn: sqlite3.Connection, stop: threading.Event) -> bool:
        """Recover, check admission and execute at most one stage. True if a stage ran."""
        recovered = recover_expired(conn)
        if recovered:
            log.warning("recovered stages with expired leases", extra={"count": recovered})
        admission = check_admission(self.settings, self.probes)
        if not admission.allowed:
            self._report_status(conn, admission.codes)
            self._note_blocked(admission.reasons)
            return False
        lease_id: str | None = None
        if self.scheduler is not None:
            # Ask the host scheduler only when there is work, not on every idle poll.
            if not has_runnable(conn, max_concurrency=self.settings.max_concurrency):
                self._report_status(conn, ())
                self._note_blocked(())
                return False
            result = self.scheduler.acquire(holder=f"bastlirna-studio/{self.settings.worker_id}")
            if not result.granted:
                code = result.code or "scheduler_unavailable"
                self._report_status(conn, (code,))
                self._note_scheduler_wait(code, result.held_by, result.expires_at)
                return False
            lease_id = result.lease_id
        self._report_status(conn, ())
        self._note_blocked(())
        try:
            claim = claim_next(
                conn,
                worker_id=self.settings.worker_id,
                lease_seconds=self.settings.lease_seconds,
                max_concurrency=self.settings.max_concurrency,
            )
            if claim is None:
                return False
            # One isolated Sentry scope per stage: its events carry the recording and stage tags.
            with sentry_sdk.isolation_scope() as scope:
                scope.set_tag("stage", claim.name)
                scope.set_tag("recording_id", claim.recording_id)
                self._execute(conn, claim, stop, lease_id)
            return True
        finally:
            if lease_id is not None and self.scheduler is not None:
                self.scheduler.release(lease_id)

    def maybe_run_retention(self, conn: sqlite3.Connection, now: float | None = None) -> bool:
        """Runs a retention pass when one is due; only called while no stage runs here."""
        moment = time.monotonic() if now is None else now
        if moment < self._retention_due:
            return False
        self._retention_due = moment + self.settings.retention_interval_seconds
        client, bucket = self.bucket if self.bucket is not None else (None, None)
        try:
            run_retention(
                conn,
                client=client,
                bucket=bucket,
                workspace_root=self.settings.workspace_dir,
                policy=RetentionPolicy(
                    abandoned_upload_days=self.settings.retention_abandoned_upload_days,
                    failed_workspace_days=self.settings.retention_failed_workspace_days,
                ),
            )
        except Exception:
            log.exception("retention pass failed")
        return True

    def _note_blocked(self, reasons: tuple[str, ...]) -> None:
        """Log host admission changes once, not on every poll."""
        if reasons and reasons != self._blocked_reasons:
            log.warning("admission paused", extra={"reasons": "; ".join(reasons)})
        elif not reasons and (self._blocked_reasons or self._busy_holder):
            log.info("admission resumed")
        self._blocked_reasons = reasons
        if not reasons:
            self._busy_holder = None

    def _note_scheduler_wait(self, code: str, held_by: str | None, expires_at: str | None) -> None:
        """Log once per holder why queued work waits for the host scheduler."""
        marker = f"{code}:{held_by}"
        if marker == self._busy_holder:
            return
        self._busy_holder = marker
        if code == "scheduler_busy":
            log.info(
                "waiting for the host scheduler: resource held by another job",
                extra={
                    "code": code,
                    "resource": self.scheduler.settings.resource if self.scheduler else None,
                    "held_by": held_by,
                    "expires_at": expires_at,
                },
            )
        else:
            log.warning("waiting for the host scheduler: not reachable", extra={"code": code})

    def _report_status(self, conn: sqlite3.Connection, codes: tuple[str, ...]) -> None:
        """Tell the UI whether admission is open; on change, else at most every 30 s."""
        fresh = time.monotonic() - self._reported_at < _STATUS_SECONDS
        if codes == self._reported_codes and fresh:
            return
        try:
            report_worker(
                conn,
                worker_id=self.settings.worker_id,
                reasons=codes,
                stale_seconds=_status_stale_seconds(self.settings),
            )
        except sqlite3.Error:
            log.warning("worker status not updated", exc_info=True)
            return
        self._reported_codes = codes
        self._reported_at = time.monotonic()

    def _execute(
        self,
        conn: sqlite3.Connection,
        claim: Claim,
        stop: threading.Event,
        lease_id: str | None = None,
    ) -> None:
        scheduler = self.scheduler
        if scheduler is not None and lease_id is not None:
            beat = _Heartbeat(
                self.settings,
                claim,
                stop,
                renew=lambda: scheduler.renew(lease_id),
                renew_seconds=scheduler.settings.renew_seconds,
            )
        else:
            beat = _Heartbeat(self.settings, claim, stop)
        thread = threading.Thread(target=beat.run, name="heartbeat", daemon=True)
        thread.start()
        error: StageError | None = None
        review_reason: str | None = None
        log.info("stage started", extra=_fields(claim))
        try:
            context = StageContext(
                claim=claim,
                settings=self.settings,
                workspace=recording_workspace(self.settings.workspace_dir, claim.recording_id),
                cancel_event=beat.cancel,
                report_progress=beat.report,
            )
            handler = self.stages.get(claim.name)
            if handler is None:
                raise StageError(
                    "stage_not_implemented",
                    f"stage {claim.name} is not implemented",
                    retryable=False,
                )
            handler(context)
        except StageCancelledError:
            pass
        except StageReviewRequiredError as review:
            review_reason = str(review)
        except StageError as stage_error:
            error = stage_error
        except Exception as unexpected:  # recorded as a retryable failure
            log.exception("stage crashed", extra=_fields(claim, code="internal_error"))
            error = StageError("internal_error", type(unexpected).__name__, retryable=True)
        finally:
            beat.done.set()
            thread.join(timeout=10)
        self._record(conn, claim, beat, error, review_reason)

    def _record(
        self,
        conn: sqlite3.Connection,
        claim: Claim,
        beat: _Heartbeat,
        error: StageError | None,
        review_reason: str | None = None,
    ) -> None:
        worker_id = self.settings.worker_id
        try:
            if beat.lease_lost.is_set():
                log.warning("lease lost", extra=_fields(claim))
                return
            if beat.shutdown.is_set():
                release(conn, stage_id=claim.stage_id, worker_id=worker_id)
                log.info("stage released for restart", extra=_fields(claim))
                return
            if beat.yielded.is_set():
                release(
                    conn,
                    stage_id=claim.stage_id,
                    worker_id=worker_id,
                    reason="host scheduler lease lost",
                )
                log.warning(
                    "stage returned to the queue: scheduler lease lost", extra=_fields(claim)
                )
                return
            if beat.cancel.is_set():
                mark_cancelled(conn, stage_id=claim.stage_id, worker_id=worker_id)
                log.info("stage cancelled", extra=_fields(claim))
            elif error is not None:
                status = fail(
                    conn,
                    stage_id=claim.stage_id,
                    worker_id=worker_id,
                    code=error.code,
                    message=error.message,
                    retryable=error.retryable,
                )
                fields = _fields(claim, code=error.code, status=status)
                if status == "failed":
                    # Permanent failure: one Sentry issue per stage and error code.
                    with sentry_sdk.new_scope() as scope:
                        scope.fingerprint = ["stage-failed", claim.name, error.code]
                        log.error("stage failed permanently", extra=fields)
                else:
                    log.warning("stage failed, will retry", extra=fields)
            else:
                complete(
                    conn, stage_id=claim.stage_id, worker_id=worker_id, review_reason=review_reason
                )
                log.info(
                    "stage needs review" if review_reason else "stage succeeded",
                    extra=_fields(claim),
                )
                if review_reason is None:
                    self._automatic_review(conn, claim.recording_id)
        except LeaseLostError:
            log.warning("lease lost before recording outcome", extra=_fields(claim))
            return
        self._cleanup(conn, claim.recording_id)

    def _automatic_review(self, conn: sqlite3.Connection, recording_id: str) -> None:
        """Automatic mode skips review only when every gate passes; otherwise explain why."""
        row = conn.execute(
            "SELECT status, mode FROM recordings WHERE id = ?", (recording_id,)
        ).fetchone()
        if row is None or row["status"] != "AWAITING_REVIEW" or row["mode"] != "automatic":
            return
        workspace = self.settings.workspace_dir / recording_id
        blockers = automatic_review_blockers(workspace)
        if blockers:
            reason = "automatic mode needs review: " + "; ".join(blockers)
            note_review_reason(conn, recording_id=recording_id, reason=reason)
            log.warning("automatic review blocked", extra={"recording_id": recording_id})
            return
        approve_review(conn, recording_id=recording_id, actor="automatic mode")
        log.info("review approved automatically", extra={"recording_id": recording_id})

    def _cleanup(self, conn: sqlite3.Connection, recording_id: str) -> None:
        row = conn.execute("SELECT status FROM recordings WHERE id = ?", (recording_id,)).fetchone()
        running = conn.execute(
            "SELECT 1 FROM stages WHERE recording_id = ? AND status = 'running'", (recording_id,)
        ).fetchone()
        # Failed recordings keep their workspace for a retry; retention handles stale ones.
        if row is not None and row["status"] in _CLEANUP_STATUSES and running is None:
            remove_recording_workspace(self.settings.workspace_dir, recording_id)
            log.info("workspace removed", extra={"recording_id": recording_id})
