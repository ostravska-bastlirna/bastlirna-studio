"""Provision Whisper models into a directory, for the worker that runs without internet.

Run once with network access (Compose profile `setup`, service `whisper-models`):
    python -m studio_worker.models --dir /models [--model large-v3-turbo]
The worker then reads the same directory with WHISPER_MODEL_DIR and HF_HUB_OFFLINE.
"""

from __future__ import annotations

import argparse
import logging
import os
from pathlib import Path

logger = logging.getLogger("studio_worker.models")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--dir", type=Path, default=Path(os.environ.get("WHISPER_MODEL_DIR", "/models"))
    )
    parser.add_argument("--model", default=os.environ.get("WHISPER_MODEL") or "large-v3-turbo")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")

    from faster_whisper.utils import download_model

    args.dir.mkdir(parents=True, exist_ok=True)
    path = download_model(args.model, cache_dir=str(args.dir))
    logger.info("model ready", extra={"model": args.model, "path": path})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
