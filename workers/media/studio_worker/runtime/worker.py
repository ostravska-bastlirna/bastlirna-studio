"""The worker loop: admission, claim, execute with heartbeats, record the outcome."""

from __future__ import annotations

import logging
import sqlite3
import threading
import time
from dataclasses import dataclass, field

from studio_worker.jobs.db import connect, require_schema
from studio_worker.jobs.queue import (
    Claim,
    LeaseLostError,
    Progress,
    claim_next,
    complete,
    fail,
    heartbeat,
    mark_cancelled,
    recover_expired,
    release,
)
from studio_worker.runtime.admission import Probes, check_admission
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.stages import (
    DEFAULT_STAGES,
    StageCancelledError,
    StageContext,
    StageError,
    StageRegistry,
)
from studio_worker.runtime.workspace import recording_workspace, remove_recording_workspace

log = logging.getLogger("studio_worker")

_CLEANUP_STATUSES = ("COMPLETED", "CANCELLED")


@dataclass
class _Heartbeat:
    """Extends the lease in its own thread and connection, also while Python code runs."""

    settings: WorkerSettings
    claim: Claim
    stop: threading.Event
    cancel: threading.Event = field(default_factory=threading.Event)
    lease_lost: threading.Event = field(default_factory=threading.Event)
    shutdown: threading.Event = field(default_factory=threading.Event)
    done: threading.Event = field(default_factory=threading.Event)
    _progress: Progress | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock)

    def report(self, progress: Progress) -> None:
        with self._lock:
            self._progress = progress

    def run(self) -> None:
        interval = self.settings.heartbeat_seconds
        next_beat = time.monotonic()
        conn = connect(self.settings.database_path)
        try:
            # Wake at least every second so shutdown is noticed quickly.
            while not self.done.wait(min(interval, 1.0)):
                if self.stop.is_set() and not self.shutdown.is_set():
                    self.shutdown.set()
                    self.cancel.set()
                if time.monotonic() < next_beat:
                    continue
                next_beat = time.monotonic() + interval
                with self._lock:
                    progress, self._progress = self._progress, None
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
    ) -> None:
        self.settings = settings
        self.stages = stages
        self.probes = probes
        self._blocked_reasons: tuple[str, ...] = ()

    def run(self, stop: threading.Event) -> None:
        conn = connect(self.settings.database_path)
        try:
            require_schema(conn)
            log.info("worker started id=%s", self.settings.worker_id)
            while not stop.is_set():
                if not self.run_once(conn, stop):
                    stop.wait(self.settings.poll_seconds)
            log.info("worker stopped id=%s", self.settings.worker_id)
        finally:
            conn.close()

    def run_once(self, conn: sqlite3.Connection, stop: threading.Event) -> bool:
        """Recover, check admission and execute at most one stage. True if a stage ran."""
        recovered = recover_expired(conn)
        if recovered:
            log.warning("recovered %d stage(s) with expired leases", recovered)
        admission = check_admission(self.settings, self.probes)
        if not admission.allowed:
            if admission.reasons != self._blocked_reasons:
                log.warning("admission paused: %s", "; ".join(admission.reasons))
            self._blocked_reasons = admission.reasons
            return False
        if self._blocked_reasons:
            log.info("admission resumed")
            self._blocked_reasons = ()
        claim = claim_next(
            conn,
            worker_id=self.settings.worker_id,
            lease_seconds=self.settings.lease_seconds,
            max_concurrency=self.settings.max_concurrency,
        )
        if claim is None:
            return False
        self._execute(conn, claim, stop)
        return True

    def _execute(self, conn: sqlite3.Connection, claim: Claim, stop: threading.Event) -> None:
        beat = _Heartbeat(self.settings, claim, stop)
        thread = threading.Thread(target=beat.run, name="heartbeat", daemon=True)
        thread.start()
        error: StageError | None = None
        log.info(
            "stage start recording=%s stage=%s attempt=%d",
            claim.recording_id,
            claim.name,
            claim.attempt,
        )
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
        except StageError as stage_error:
            error = stage_error
        except Exception as unexpected:  # recorded as a retryable failure
            log.exception("stage crashed recording=%s stage=%s", claim.recording_id, claim.name)
            error = StageError("internal_error", type(unexpected).__name__, retryable=True)
        finally:
            beat.done.set()
            thread.join(timeout=10)
        self._record(conn, claim, beat, error)

    def _record(
        self, conn: sqlite3.Connection, claim: Claim, beat: _Heartbeat, error: StageError | None
    ) -> None:
        worker_id = self.settings.worker_id
        try:
            if beat.lease_lost.is_set():
                log.warning("lease lost recording=%s stage=%s", claim.recording_id, claim.name)
                return
            if beat.shutdown.is_set():
                release(conn, stage_id=claim.stage_id, worker_id=worker_id)
                log.info("stage released for restart stage=%s", claim.name)
                return
            if beat.cancel.is_set():
                mark_cancelled(conn, stage_id=claim.stage_id, worker_id=worker_id)
                log.info("stage cancelled recording=%s stage=%s", claim.recording_id, claim.name)
            elif error is not None:
                status = fail(
                    conn,
                    stage_id=claim.stage_id,
                    worker_id=worker_id,
                    code=error.code,
                    message=error.message,
                    retryable=error.retryable,
                )
                log.warning("stage %s code=%s stage=%s", status, error.code, claim.name)
            else:
                complete(conn, stage_id=claim.stage_id, worker_id=worker_id)
                log.info("stage succeeded recording=%s stage=%s", claim.recording_id, claim.name)
        except LeaseLostError:
            log.warning("lease lost before recording outcome stage=%s", claim.name)
            return
        self._cleanup(conn, claim.recording_id)

    def _cleanup(self, conn: sqlite3.Connection, recording_id: str) -> None:
        row = conn.execute("SELECT status FROM recordings WHERE id = ?", (recording_id,)).fetchone()
        running = conn.execute(
            "SELECT 1 FROM stages WHERE recording_id = ? AND status = 'running'", (recording_id,)
        ).fetchone()
        # Failed recordings keep their workspace for a retry; retention handles stale ones.
        if row is not None and row["status"] in _CLEANUP_STATUSES and running is None:
            remove_recording_workspace(self.settings.workspace_dir, recording_id)
            log.info("workspace removed recording=%s", recording_id)
