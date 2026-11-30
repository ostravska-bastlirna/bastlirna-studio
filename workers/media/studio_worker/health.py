"""Container health check: the database is reachable at the required schema version and
FFmpeg is installed. Exit code 0 when healthy (used by the Compose healthcheck)."""

from __future__ import annotations

import os
import shutil
import sys

from studio_worker.jobs.db import MIN_SCHEMA_VERSION, connect


def main() -> int:
    path = os.environ.get("DATABASE_PATH")
    if not path or shutil.which("ffmpeg") is None:
        return 1
    try:
        conn = connect(path)
        try:
            version = int(conn.execute("PRAGMA user_version").fetchone()[0])
        finally:
            conn.close()
    except Exception:
        return 1
    return 0 if version >= MIN_SCHEMA_VERSION else 1


if __name__ == "__main__":
    sys.exit(main())
