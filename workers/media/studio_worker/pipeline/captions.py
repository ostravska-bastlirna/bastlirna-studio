"""Kinetic reel subtitles: short one-line phrases revealed word by word.

Words are grouped into phrases of at most four words that break at punctuation, pauses
and the safe width. `reel_graphics` draws them with Pillow: spoken words appear in
steps, the current word sits in an azure block (terminal selection), keywords stay
azure. No libass needed, so output is identical on every platform. Styling follows
docs/brand.md (IBM Plex Mono, #F0F1ED on #05080C, square corners, no shadows); the
video styling is **Derived** and awaits approval on a sample (PLAN.md Q11).
"""

from __future__ import annotations

import os
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import ImageFont

from studio_worker.runtime.stages import StageError

TEXT = (0xF0, 0xF1, 0xED, 255)
KEYWORD = (0x2F, 0xD6, 0xFF, 255)
BOX = (0x05, 0x08, 0x0C, 235)
FONT_SIZE = 80
PADDING = 24
MAX_WORDS = 4  # word groups per phrase (a clitic travels with its word)
MAX_CAPTION_SECONDS = 2.4
GAP_BREAK = 0.6
MIN_TOKEN = 0.15  # every revealed word stays visible at least this long
_SENTENCE_END = re.compile(r"[.!?…]$")
_PHRASE_END = re.compile("[,;:\u2013\u2014]$")  # also en and em dash
# Czech one-letter prepositions and conjunctions must not end a phrase.
_CLITICS = {"a", "i", "k", "o", "s", "u", "v", "z", "A", "I", "K", "O", "S", "U", "V", "Z"}
_NUMBER = re.compile(r"^\d[\d.,:%]*$")
_FONT_DIRS = (Path("/usr/share/fonts"), Path("/usr/local/share/fonts"))

Font = ImageFont.FreeTypeFont | ImageFont.ImageFont


def load_font(size: int = FONT_SIZE, weight: str = "SemiBold") -> Font:
    """IBM Plex Mono in the given weight. A fallback font only when explicitly enabled.

    STUDIO_FONT_PATH may point to one font file or to a directory with the Plex files.
    """
    pattern = f"IBMPlexMono-{weight}.*"
    folders: list[Path] = []
    candidates: list[str] = []
    override = os.environ.get("STUDIO_FONT_PATH")
    if override and Path(override).is_dir():
        folders.append(Path(override))
    elif override:
        candidates.append(override)
    folders += [folder for folder in _FONT_DIRS if folder.is_dir()]
    for folder in folders:
        candidates += [str(path) for path in sorted(folder.rglob(pattern))]
    for candidate in candidates:
        if Path(candidate).is_file():
            return ImageFont.truetype(candidate, size)
    if os.environ.get("STUDIO_ALLOW_FALLBACK_FONT") == "1":
        return ImageFont.load_default(size)
    raise StageError(
        "font_missing", "IBM Plex Mono is not installed (fonts-ibm-plex)", retryable=False
    )


@dataclass(frozen=True)
class Caption:
    start: float  # seconds from the start of the reel
    end: float
    lines: tuple[tuple[tuple[str, bool], ...], ...]  # line → (token, is keyword)
    # When each token (in reading order) is spoken, seconds from the start of the reel.
    times: tuple[float, ...] = ()

    @property
    def tokens(self) -> list[tuple[str, bool]]:
        return [token for line in self.lines for token in line]

    @property
    def text(self) -> str:
        return " ".join(token for token, _ in self.tokens)


def _tokens(words: Sequence[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Glue clitics and numbers to the following word so they never end a phrase."""
    groups: list[list[dict[str, Any]]] = []
    pending: list[dict[str, Any]] = []
    for word in words:
        pending.append(word)
        if word["text"] in _CLITICS or _NUMBER.match(word["text"]):
            continue
        groups.append(pending)
        pending = []
    if pending:
        groups.append(pending)
    return groups


def build_captions(
    words: Sequence[dict[str, Any]],
    *,
    offset: float,
    font: Font,
    max_width: int,
    keywords: Sequence[str] = (),
) -> list[Caption]:
    """Group words (main-audio times) into one-line phrases of at most four words."""
    marked = {k.lower() for k in keywords}

    def is_key(text: str) -> bool:
        bare = text.strip(".,!?…:;\"'()").lower()
        return bare in marked or bool(_NUMBER.match(bare))

    captions: list[Caption] = []
    phrase: list[dict[str, Any]] = []
    groups = 0
    last_end = 0.0

    def flush() -> None:
        nonlocal phrase, groups
        if phrase:
            captions.append(
                Caption(
                    start=float(phrase[0]["start"]) - offset,
                    end=last_end - offset,
                    lines=(tuple((w["text"], is_key(w["text"])) for w in phrase),),
                    times=tuple(float(w["start"]) - offset for w in phrase),
                )
            )
        phrase, groups = [], 0

    for group in _tokens(words):
        group_start = float(group[0]["start"])
        if phrase and (
            group_start - last_end > GAP_BREAK
            or group_start - float(phrase[0]["start"]) > MAX_CAPTION_SECONDS
            or groups >= MAX_WORDS
            or font.getlength(" ".join(w["text"] for w in [*phrase, *group])) > max_width
        ):
            flush()
        phrase.extend(group)
        groups += 1
        last_end = float(group[-1]["end"])
        if _SENTENCE_END.search(group[-1]["text"]) or _PHRASE_END.search(group[-1]["text"]):
            flush()
    flush()
    # Captions stay until the next one starts (no flicker in short pauses).
    for index in range(len(captions) - 1):
        current, nxt = captions[index], captions[index + 1]
        if nxt.start - current.end < GAP_BREAK:
            captions[index] = Caption(current.start, nxt.start, current.lines, current.times)
    for index, caption in enumerate(captions):
        limit = captions[index + 1].start if index + 1 < len(captions) else None
        captions[index] = _reveal_every_token(caption, limit)
    return captions


def _reveal_every_token(caption: Caption, limit: float | None) -> Caption:
    """Make sure the last words are revealed before the caption disappears.

    Whisper can place a word at the very end of its phrase (or give it no length), so
    its reveal time would equal the caption end and it would never be drawn.
    """
    if not caption.times:
        return caption
    end = caption.end
    if caption.times[-1] > end - MIN_TOKEN:
        wanted = caption.times[-1] + MIN_TOKEN
        end = max(end, wanted if limit is None else min(wanted, limit))
    times = list(caption.times)
    for k in range(1, len(times)):
        times[k] = max(times[k], times[k - 1])
    count = len(times)
    for k in range(count):
        times[k] = max(caption.start, min(times[k], end - MIN_TOKEN * (count - k)))
    return Caption(caption.start, end, caption.lines, tuple(times))


def build_edited_captions(
    cues: Sequence[dict[str, Any]],
    *,
    font: Font,
    max_width: int,
    keywords: Sequence[str] = (),
) -> list[Caption]:
    captions: list[Caption] = []
    for cue in cues:
        tokens = str(cue["text"]).split()
        step = (float(cue["end"]) - float(cue["start"])) / max(len(tokens), 1)
        words = [
            {
                "text": text,
                "start": float(cue["start"]) + i * step,
                "end": float(cue["start"]) + (i + 1) * step,
            }
            for i, text in enumerate(tokens)
        ]
        # Split within this cue only. Adjacent edited cues must never be merged.
        captions.extend(
            build_captions(words, offset=0, font=font, max_width=max_width, keywords=keywords)
        )
    return captions
