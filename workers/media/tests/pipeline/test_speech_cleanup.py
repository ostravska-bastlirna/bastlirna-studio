"""Conservative cleanup preserves real speech while tightening dead time and hesitation."""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from studio_worker.pipeline.speech_cleanup import clean_highlight, cleanup_cuts


def word(text: str, start: float, end: float, probability: float = 0.99) -> dict[str, Any]:
    return {"text": text, "start": start, "end": end, "probability": probability}


def test_removes_subsecond_pauses_and_empty_edges_without_cutting_word_tails() -> None:
    words = [word("První", 1, 1.4), word("věta.", 2.3, 2.7)]
    cuts = cleanup_cuts(words, 0, 4)
    assert cuts == [(0, 0.88), (1.52, 2.18), (2.82, 4)]
    assert all(not (a < w["end"] and w["start"] < b) for a, b in cuts for w in words)


def test_removes_explicit_fillers_and_combines_the_surrounding_pause() -> None:
    words = [
        word("Stavím", 0, 0.5),
        word("ehm,", 0.8, 1.2),
        word("ááá", 1.4, 1.8),
        word("stanici.", 2.2, 2.8),
    ]
    assert cleanup_cuts(words, 0, 2.8) == [(0.62, 2.08)]


def test_keeps_meaningful_or_uncertain_words_and_short_natural_gaps() -> None:
    words = [
        word("Aha,", 0, 0.3),
        word("a", 0.35, 0.5),
        word("ahoj", 0.55, 0.9),
        word("prostě", 1, 1.4),
        word("ehm", 1.5, 1.7, 0.2),
    ]
    assert cleanup_cuts(words, 0, 1.7) == []
    assert cleanup_cuts([], 0, 10) == []


def test_protected_speech_or_human_keep_is_never_removed() -> None:
    words = [word("Ano.", 0, 0.5), word("ehm", 0.8, 1.2), word("Dál.", 2.2, 2.8)]
    assert cleanup_cuts(words, 0, 2.8, protected=[(0.5, 2.2)]) == []
    overlap = [word("ehm", 0, 0.5), word("slovo", 0.3, 0.8)]
    assert all(b <= 0.3 for a, b in cleanup_cuts(overlap, 0, 0.8))


def test_reel_cleanup_maps_kept_speech_to_source_ranges_across_montage_parts() -> None:
    highlight = {
        "id": "H01",
        "start": 10,
        "end": 22,
        "segments": [{"start": 10, "end": 12}, {"start": 20, "end": 22}],
    }
    words = [
        word("První", 10, 10.4),
        word("ehm", 10.7, 11.1),
        word("téma.", 11.4, 12),
        word("Druhé", 20, 20.4),
        word("téma.", 21.3, 22),
    ]
    result = clean_highlight(highlight, {"segments": [{"words": words}]})
    assert result["segments"] == [
        {"start": 10, "end": 10.533333333333333},
        {"start": 11.266666666666667, "end": 12},
        {"start": 20, "end": 20.533333333333335},
        {"start": 21.166666666666668, "end": 22},
    ]
    assert highlight["segments"] == [{"start": 10, "end": 12}, {"start": 20, "end": 22}]
    assert clean_highlight(highlight, {"segments": []}) == highlight


def test_edit_plan_persists_edge_silence_and_hesitation_cuts(
    conn: sqlite3.Connection,
    db_path: Path,
    tmp_path: Path,
) -> None:
    import json
    import threading

    from studio_worker.jobs.queue import Claim
    from studio_worker.pipeline.edit_plan import edit_plan
    from studio_worker.pipeline.services import StageServices
    from studio_worker.pipeline.workdir import read_manifest, work_dir, write_json
    from studio_worker.runtime.settings import WorkerSettings
    from studio_worker.runtime.stages import StageContext
    from studio_worker.storage.store import LocalObjectStore
    from tests.jobs.conftest import add_recording

    recording, stages = add_recording(conn, ["edit_plan"])
    conn.execute(
        "UPDATE recordings SET input_json = ? WHERE id = ?",
        (json.dumps({"mode": "review"}), recording),
    )
    ctx = StageContext(
        Claim(stages["edit_plan"], recording, "edit_plan", 1, "x"),
        WorkerSettings(worker_id="t", database_path=db_path, workspace_dir=tmp_path),
        tmp_path / recording,
        threading.Event(),
        lambda _p: None,
    )
    work = work_dir(ctx.workspace)
    write_json(
        work / "transcript.json",
        {
            "segments": [
                {
                    "words": [
                        word("Stavím", 0.5, 1),
                        word("ehm", 1.3, 1.7),
                        word("stanici.", 2.2, 2.8),
                    ]
                }
            ]
        },
    )
    write_json(work / "audio.json", {"source_role": "microphone"})
    write_json(work / "probe.json", {"sources": {"microphone": {"duration": 4}}})
    edit_plan(
        ctx, StageServices(store=LocalObjectStore(tmp_path / "store"), transcriber=lambda _r: [])
    )
    decisions = read_manifest(ctx.workspace, "edit_decisions.json")["decisions"]
    assert [(d["start"], d["end"]) for d in decisions] == [(0, 0.38), (1.12, 2.08), (2.92, 4)]
    assert all(d["source"] == "auto" and d["status"] == "proposed" for d in decisions)
