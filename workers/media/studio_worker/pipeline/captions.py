"""Burned-in reel subtitles rendered as transparent PNGs with Pillow.

No libass needed: FFmpeg only overlays the images, so output is identical on every
platform. Styling follows docs/brand.md (IBM Plex Mono, #F0F1ED on #05080C, keywords
in azure #2FD6FF, square corners, no shadows). The exact video styling is derived and
awaits approval on a sample (PLAN.md Q11).
"""

from __future__ import annotations

import os
import re
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

from studio_worker.runtime.stages import StageError

TEXT = (0xF0, 0xF1, 0xED, 255)
KEYWORD = (0x2F, 0xD6, 0xFF, 255)
BOX = (0x05, 0x08, 0x0C, 235)
FONT_SIZE = 64
PADDING = 24
LINE_GAP = 14
MAX_LINES = 2
MAX_CAPTION_SECONDS = 3.5
GAP_BREAK = 0.6
# Czech one-letter prepositions and conjunctions must not end a line.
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


def _tokens(words: Sequence[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Glue clitics and numbers to the following word so they never end a line."""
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
    """Group words (main-audio times) into captions of at most two lines."""
    marked = {k.lower() for k in keywords}

    def is_key(text: str) -> bool:
        bare = text.strip(".,!?…:;\"'()").lower()
        return bare in marked or bool(_NUMBER.match(bare))

    captions: list[Caption] = []
    lines: list[list[dict[str, Any]]] = [[]]
    first_time: float | None = None
    last_end = 0.0

    def flush() -> None:
        nonlocal lines, first_time
        if first_time is not None and any(lines):
            rendered = tuple(
                tuple((w["text"], is_key(w["text"])) for w in line) for line in lines if line
            )
            captions.append(
                Caption(start=first_time - offset, end=last_end - offset, lines=rendered)
            )
        lines, first_time = [[]], None

    for group in _tokens(words):
        group_start = float(group[0]["start"])
        if first_time is not None and (
            group_start - last_end > GAP_BREAK or group_start - first_time > MAX_CAPTION_SECONDS
        ):
            flush()
        candidate = " ".join(w["text"] for w in [*lines[-1], *group])
        if lines[-1] and font.getlength(candidate) > max_width:
            if len(lines) == MAX_LINES:
                flush()
            else:
                lines.append([])
        lines[-1].extend(group)
        first_time = group_start if first_time is None else first_time
        last_end = float(group[-1]["end"])
        if re.search(r"[.!?…]$", group[-1]["text"]):
            flush()
    flush()
    # Captions stay until the next one starts (no flicker in short pauses).
    for index in range(len(captions) - 1):
        nxt = captions[index + 1]
        if nxt.start - captions[index].end < GAP_BREAK:
            captions[index] = Caption(captions[index].start, nxt.start, captions[index].lines)
    return captions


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
        # Wrap within this cue only. Adjacent edited cues must never be merged.
        captions.extend(
            build_captions(words, offset=0, font=font, max_width=max_width, keywords=keywords)
        )
    return captions


def render_caption(caption: Caption, font: Font, path: Path) -> tuple[int, int]:
    """Write one caption PNG; returns (width, height) of the text block."""
    widths = [int(font.getlength(" ".join(t for t, _ in line))) for line in caption.lines]
    ascent, descent = (
        font.getmetrics() if isinstance(font, ImageFont.FreeTypeFont) else (FONT_SIZE, 0)
    )
    line_height = ascent + descent
    width = max(widths) + 2 * PADDING
    height = len(caption.lines) * line_height + (len(caption.lines) - 1) * LINE_GAP + 2 * PADDING
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, width - 1, height - 1), fill=BOX)
    y = PADDING
    space = font.getlength(" ")
    for line, line_width in zip(caption.lines, widths, strict=True):
        x = (width - line_width) / 2
        for token, keyword in line:
            draw.text((x, y), token, font=font, fill=KEYWORD if keyword else TEXT)
            x += font.getlength(token) + space
        y += line_height + LINE_GAP
    image.save(path)
    return width, height
