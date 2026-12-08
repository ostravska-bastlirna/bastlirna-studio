from __future__ import annotations

from itertools import pairwise
from typing import Any

from PIL import ImageFont

from studio_worker.pipeline.captions import MIN_TOKEN, build_captions
from studio_worker.pipeline.speech_cleanup import cleanup_cuts
from studio_worker.pipeline.transcript import build_transcript
from studio_worker.pipeline.word_timing import COLLAPSED, repair_word_times, transcript_words


def _word(text: str, start: float, end: float) -> dict[str, Any]:
    return {"text": text, "start": start, "end": end, "probability": 0.9}


# Shape seen in a real reel: Whisper collapses English terms to zero length.
COLLAPSED_WORDS = [
    _word("vlastně", 5.00, 5.46),
    _word("je", 5.46, 5.60),
    _word("to", 5.60, 5.72),
    _word("Full", 5.72, 5.72),
    _word("HD,", 5.72, 6.32),
    _word("30", 6.56, 7.44),
    _word("fps,", 7.44, 7.44),
    _word("50", 7.84, 8.38),
    _word("megabit.", 8.38, 8.38),
]


def test_collapsed_words_get_length_and_keep_order() -> None:
    repaired = repair_word_times(COLLAPSED_WORDS, limit=9.12)

    assert [w["text"] for w in repaired] == [w["text"] for w in COLLAPSED_WORDS]
    assert all(w["end"] - w["start"] >= COLLAPSED for w in repaired)
    for previous, current in pairwise(repaired):
        assert current["start"] >= previous["end"] - 1e-9
    # "fps," took part of the shared span and grew into the pause, but not past "50".
    fps = repaired[6]
    assert fps["start"] < 7.44 and fps["end"] <= 7.84
    assert repaired[-1]["end"] <= 9.12


def test_repair_is_idempotent_and_leaves_normal_words_alone() -> None:
    once = repair_word_times(COLLAPSED_WORDS, limit=9.12)
    assert repair_word_times(once, limit=9.12) == once
    normal = COLLAPSED_WORDS[:3]
    assert repair_word_times(normal) == normal


def test_transcript_repairs_words_and_sentences_stay_valid() -> None:
    raw = {
        "model": "test",
        "segments": [
            {"start": 5.0, "end": 8.4, "text": "...", "words": COLLAPSED_WORDS},
            {"start": 9.12, "end": 9.6, "text": "Teda", "words": [_word("Teda", 9.12, 9.52)]},
        ],
    }
    data = build_transcript(raw, "cs")
    words = [w for segment in data["segments"] for w in segment["words"]]
    assert all(w["end"] - w["start"] >= COLLAPSED for w in words)
    assert all(s["end"] > s["start"] for s in data["sentences"])


def test_cleanup_never_cuts_a_collapsed_word() -> None:
    words = transcript_words({"segments": [{"start": 5.0, "end": 8.4, "words": COLLAPSED_WORDS}]})
    cuts = cleanup_cuts(words, 5.0, 9.0)
    for word in words:
        assert not any(a < word["end"] and word["start"] < b for a, b in cuts), word["text"]


def test_every_caption_word_is_revealed_before_the_caption_ends() -> None:
    font = ImageFont.load_default(40)
    captions = build_captions(COLLAPSED_WORDS, offset=0.0, font=font, max_width=2000)

    assert "Full" in " ".join(c.text for c in captions)
    for caption in captions:
        assert caption.times[-1] <= caption.end - MIN_TOKEN + 1e-9, caption.text
        assert list(caption.times) == sorted(caption.times)
    for current, nxt in pairwise(captions):
        assert current.end <= nxt.start + 1e-9
