"""Stage persist: upload final outputs and keep-forever metadata to object storage.

After this stage succeeds the recording is COMPLETED and the worker deletes the local
workspace, so everything worth keeping must be published here.
"""

from __future__ import annotations

from pathlib import Path

from studio_worker.jobs.db import connect
from studio_worker.pipeline.publish import Published, publish
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.workdir import work_dir, write_manifest
from studio_worker.runtime.stages import StageContext, StageError
from studio_worker.storage.keys import StorageArea

# (relative path or glob inside the workspace, artifact kind, area, folder in that area)
_OUTPUTS: tuple[tuple[str, str, StorageArea, str], ...] = (
    ("output/lecture.mp4", "lecture_video", "outputs", "lecture"),
    ("output/reels/*.mp4", "reel", "outputs", "reels"),
    ("output/subtitles/*.srt", "subtitles_srt", "outputs", "subtitles"),
    ("output/subtitles/*.vtt", "subtitles_vtt", "outputs", "subtitles"),
    ("output/transcript/*.txt", "transcript", "outputs", "transcript"),
    ("work/transcript.json", "transcript", "outputs", "transcript"),
    ("output/metadata/*.txt", "metadata", "outputs", "metadata"),
    ("work/metadata.json", "metadata", "outputs", "metadata"),
    ("work/render.json", "metadata", "outputs", "metadata"),
    ("work/check.json", "metadata", "outputs", "metadata"),
    ("work/highlights.validated.json", "highlights", "outputs", "metadata"),
    ("work/edit_decisions.json", "edit_decisions", "outputs", "metadata"),
)


def _matches(workspace: Path, pattern: str) -> list[Path]:
    return sorted(path for path in workspace.glob(pattern) if path.is_file())


def persist(ctx: StageContext, services: StageServices) -> None:
    if not (work_dir(ctx.workspace) / "transcript.json").exists():
        raise StageError(
            "missing_stage_output", "nothing to persist: no transcript", retryable=False
        )
    published: list[Published] = []
    for pattern, kind, area, folder in _OUTPUTS:
        for path in _matches(ctx.workspace, pattern):
            ctx.check_cancelled()
            published.append(
                publish(ctx, services, path, kind=kind, area=area, segments=(folder, path.name))
            )
    artifacts = [
        {"key": item.key, "kind": item.kind, "sha256": item.sha256, "size_bytes": item.size_bytes}
        for item in published
    ]
    write_manifest(ctx.workspace, "persist.json", {"version": 1, "artifacts": artifacts})
    conn = connect(ctx.settings.database_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM reel_revisions WHERE recording_id = ?", (ctx.claim.recording_id,))
        conn.execute("COMMIT")
    finally:
        conn.close()
