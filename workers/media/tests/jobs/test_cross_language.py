"""The worker processes a recording created by the TypeScript repository (packages/db)."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

import pytest

from studio_worker.jobs.db import connect, require_schema
from studio_worker.jobs.queue import claim_next, complete
from tests.jobs.conftest import recording_status

REPO = Path(__file__).resolve().parents[4]
SEED = REPO / "packages" / "db" / "scripts" / "seed-recording.ts"


@pytest.mark.integration
def test_worker_runs_a_recording_submitted_by_the_web_layer(tmp_path: Path) -> None:
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        pytest.skip("pnpm is not installed")
    db_path = tmp_path / "studio.sqlite"
    result = subprocess.run(  # noqa: S603 - fixed argument list, no shell
        [
            pnpm,
            "--silent",
            "--dir",
            str(REPO / "packages" / "db"),
            "exec",
            "tsx",
            str(SEED),
            str(db_path),
        ],
        capture_output=True,
        text=True,
        timeout=120,
        check=True,
    )
    recording_id = result.stdout.strip().splitlines()[-1]

    conn = connect(db_path)
    require_schema(conn)
    names = []
    while (claim := claim_next(conn, worker_id="w1", lease_seconds=60)) is not None:
        names.append(claim.name)
        complete(conn, stage_id=claim.stage_id, worker_id="w1")

    # single_video skips sync; the worker stops at the human review gate.
    assert names == ["ingest", "join", "probe", "proxy", "audio", "transcript"]
    assert recording_status(conn, recording_id) == "AWAITING_REVIEW"
    conn.close()
