"""Entry point: `python -m studio_worker`."""

from __future__ import annotations

import logging
import signal
import sys
import threading
from types import FrameType

from studio_worker.observability import init_observability, shutdown_observability
from studio_worker.pipeline.registry import build_stages
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.transcript import faster_whisper_command
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.worker import Worker
from studio_worker.storage.config import StorageConfig
from studio_worker.storage.objects import make_client
from studio_worker.storage.store import S3ObjectStore


def main() -> int:
    init_observability("worker")
    stop = threading.Event()

    def request_stop(signum: int, _frame: FrameType | None) -> None:
        logging.getLogger("studio_worker").info("stop signal received", extra={"code": str(signum)})
        stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    try:
        storage = StorageConfig.from_env()
        services = StageServices(
            store=S3ObjectStore(make_client(storage), storage.bucket),
            transcriber=faster_whisper_command,
        )
        Worker(WorkerSettings.from_env(), stages=build_stages(services)).run(stop)
    finally:
        shutdown_observability()
    return 0


if __name__ == "__main__":
    sys.exit(main())
