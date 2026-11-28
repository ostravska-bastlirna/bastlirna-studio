"""Entry point: `python -m studio_worker`."""

from __future__ import annotations

import logging
import signal
import sys
import threading
from types import FrameType

from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.worker import Worker


def main() -> int:
    logging.basicConfig(
        level=logging.INFO,
        stream=sys.stdout,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    stop = threading.Event()

    def request_stop(signum: int, _frame: FrameType | None) -> None:
        logging.getLogger("studio_worker").info("signal %d received, stopping", signum)
        stop.set()

    signal.signal(signal.SIGTERM, request_stop)
    signal.signal(signal.SIGINT, request_stop)
    Worker(WorkerSettings.from_env()).run(stop)
    return 0


if __name__ == "__main__":
    sys.exit(main())
