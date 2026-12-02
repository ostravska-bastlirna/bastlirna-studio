"""Entry point: `python -m studio_worker`."""

from __future__ import annotations

import logging
import os
import signal
import sys
import threading
from types import FrameType
from typing import cast

from studio_worker.ai.provider import OllamaProvider
from studio_worker.ai.settings import AISettings
from studio_worker.jobs.retention import BucketClient
from studio_worker.observability import init_observability, shutdown_observability
from studio_worker.pipeline.registry import build_stages
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.transcript import faster_whisper_command
from studio_worker.runtime.scheduler import SchedulerClient, SchedulerSettings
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
        client = make_client(storage)
        ai = AISettings.from_env()
        services = StageServices(
            store=S3ObjectStore(client, storage.bucket),
            transcriber=faster_whisper_command,
            llm=OllamaProvider(ai) if ai is not None else None,
            ai=ai,
        )
        scheduler_settings = SchedulerSettings.from_env(os.environ)
        if scheduler_settings is not None:
            logging.getLogger("studio_worker").info(
                "host scheduler lease enabled",
                extra={"resource": scheduler_settings.resource},
            )
        Worker(
            WorkerSettings.from_env(),
            stages=build_stages(services),
            scheduler=SchedulerClient(scheduler_settings) if scheduler_settings else None,
            # boto3's typed client satisfies the keyword-only calls retention makes.
            bucket=(cast(BucketClient, client), storage.bucket),
        ).run(stop)
    finally:
        shutdown_observability()
    return 0


if __name__ == "__main__":
    sys.exit(main())
