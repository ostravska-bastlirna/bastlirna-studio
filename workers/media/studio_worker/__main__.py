"""Entry point: `python -m studio_worker`."""

from __future__ import annotations

import logging
import signal
import sys
import threading
from types import FrameType

from studio_worker.observability import init_observability, shutdown_observability
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.worker import Worker


def main() -> int:
    init_observability("worker")
    stop = threading.Event()

    def request_stop(signum: int, _frame: FrameType | None) -> None:
        logging.getLogger("studio_worker").info("stop signal received", extra={"code": str(signum)})
        stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    try:
        Worker(WorkerSettings.from_env()).run(stop)
    finally:
        shutdown_observability()
    return 0


if __name__ == "__main__":
    sys.exit(main())
