"""Full flow with mocked AI (TASK-018, AC1/AC6/AC8 without the browser and tusd).

create → upload (registered, stored, checked) → submit → process → human review → approve
→ render an MP4 → retrieve outputs → restart the worker → still completed.

The web steps run the same packages/db functions the web app calls (scripts/e2e-driver.ts),
the worker runs the real stages on synthetic media with a scripted LLM and a fake
transcriber. Not covered here: the tus protocol itself (resume after an interrupted
request; see apps/web/e2e/upload.e2e.ts) and the browser UI.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any

import pytest

from studio_worker.jobs.db import connect, require_schema
from studio_worker.pipeline.registry import build_stages
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import keep_ranges
from studio_worker.runtime.settings import WorkerSettings
from studio_worker.runtime.worker import Worker
from studio_worker.storage.store import LocalObjectStore
from tests.ai.test_automatic_pipeline import AI, CHUNK, FINAL
from tests.ai.test_editorial import ScriptedProvider
from tests.media_fixtures import MediaFixtures
from tests.pipeline.test_pipeline import ROOMY, _errors, fake_transcriber

REPO = Path(__file__).resolve().parents[4]
DRIVER = REPO / "packages" / "db" / "scripts" / "e2e-driver.ts"
FRAME = 1 / 30

pytestmark = pytest.mark.integration


@pytest.fixture
def web(tmp_path: Path) -> Any:
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        pytest.skip("pnpm is not installed")
    db_path = tmp_path / "studio.sqlite"

    def call(command: str, *args: str) -> Any:
        result = subprocess.run(  # noqa: S603 - fixed argument list, no shell
            [
                pnpm,
                "--silent",
                "--dir",
                str(REPO / "packages" / "db"),
                "exec",
                "tsx",
                str(DRIVER),
                command,
                str(db_path),
                *args,
            ],
            capture_output=True,
            text=True,
            timeout=120,
            check=True,
        )
        return json.loads(result.stdout.strip().splitlines()[-1])

    call.db_path = db_path  # type: ignore[attr-defined]
    return call


def _worker(db_path: Path, tmp_path: Path, provider: ScriptedProvider) -> Worker:
    settings = WorkerSettings(
        worker_id="e2e", database_path=db_path, workspace_dir=tmp_path / "workspace",
        heartbeat_seconds=0.5, lease_seconds=60, poll_seconds=5,
        reel_min_seconds=3, reel_max_seconds=15,
    )  # fmt: skip
    services = StageServices(
        store=LocalObjectStore(tmp_path / "store"),
        transcriber=fake_transcriber,
        llm=provider,
        ai=AI,
    )
    return Worker(settings, stages=build_stages(services), probes=ROOMY)


def _drain(worker: Worker, db_path: Path) -> int:
    conn = connect(db_path)
    try:
        ran = 0
        while ran < 40 and worker.run_once(conn, threading.Event()):
            ran += 1
        return ran
    finally:
        conn.close()


def test_create_upload_process_review_render_retrieve_restart(
    web: Any, media: MediaFixtures, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("STUDIO_ALLOW_FALLBACK_FONT", "1")
    db_path: Path = web.db_path
    store = tmp_path / "store"

    # 1. Create the recording (organizer form).
    recording_id = web("create")["recordingId"]

    # 2. Upload every source: pre-create hook, stored object, post-finish check.
    for role, source in (
        ("camera", media.camera),
        ("microphone", media.microphone),
        ("screen", media.screen),
    ):
        key = web("register", recording_id, role, "1", str(source))["objectKey"]
        target = store / key
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
        assert web("finish", key, str(target))["status"] == "uploaded"

    # 3. Submit: only now does the recording enter the queue (idempotent on repeat).
    assert web("submit", recording_id)["recording"]["status"] == "QUEUED"
    assert web("submit", recording_id)["recording"]["status"] == "QUEUED"

    # 4. Process up to the human review gate.
    provider = ScriptedProvider([CHUNK, FINAL])
    assert _drain(_worker(db_path, tmp_path, provider), db_path) > 0
    conn = connect(db_path)
    require_schema(conn)
    assert _errors(conn, recording_id) == []
    assert web("status", recording_id)["status"] == "AWAITING_REVIEW"

    # 5. A restarted worker does not move past the gate on its own.
    assert _drain(_worker(db_path, tmp_path, ScriptedProvider([])), db_path) == 0
    assert web("status", recording_id)["status"] == "AWAITING_REVIEW"

    # 6. The organizer approves; the render phase runs.
    assert web("approve", recording_id)["status"] == "RENDERING"
    assert _drain(_worker(db_path, tmp_path, ScriptedProvider([])), db_path) > 0
    assert _errors(conn, recording_id) == []
    assert web("status", recording_id)["status"] == "COMPLETED"

    # 7. The MP4 matches the cut list (plus intro and outro), to within two frames.
    metadata = store / "recordings" / recording_id / "outputs" / "metadata"
    decisions = json.loads((metadata / "edit_decisions.json").read_text())["decisions"]
    render = json.loads((metadata / "render.json").read_text())
    # The synthetic recordings are 20 s long (tests/media_fixtures.py).
    kept = sum(end - start for start, end in keep_ranges(decisions, 20.0))
    branding = render["intro_duration"] + render["outro_duration"]
    assert render["duration"] == pytest.approx(kept + branding, abs=2 * FRAME)
    rendered = sum(s["main_end"] - s["main_start"] for s in render["segments"])
    assert rendered == pytest.approx(kept, abs=2 * FRAME)

    # 8. The web app lists the outputs and every one is stored.
    outputs = web("outputs", recording_id)
    kinds = {item["kind"] for item in outputs}
    assert {"lecture_video", "reel", "transcript"} <= kinds
    for item in outputs:
        stored = store / item["objectKey"]
        assert stored.is_file()
        assert stored.stat().st_size == item["sizeBytes"]

    # 9. Restart: nothing runs again and the recording stays completed.
    assert _drain(_worker(db_path, tmp_path, ScriptedProvider([])), db_path) == 0
    assert web("status", recording_id)["status"] == "COMPLETED"
    assert web("outputs", recording_id) == outputs
    conn.close()
