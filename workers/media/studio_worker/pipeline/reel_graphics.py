"""Reel graphics drawn with Pillow as one transparent overlay track.

Everything moves in whole frames (step animation, docs/brand.md motion rules): the
title strip types `> title` with a block cursor, subtitles reveal word by word with the
current word in an azure block, the speaker card appears in two steps and leaves after
three seconds, a montage part opens with a scan-line wipe and the last part ends with
the logo card. Consecutive frames that look the same share one PNG, so a minute of reel
needs a few hundred images. FFmpeg reads them through the concat demuxer as one RGBA
stream and overlays it once. The progress trace is not part of the track: it moves every
frame and FFmpeg draws it (see `progress_filter`).

All positions are for 1080x1920. The look is **Derived** from docs/brand.md and awaits
approval on a sample (PLAN.md Q11).
"""

from __future__ import annotations

import math
from collections.abc import Callable, Hashable, Sequence
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from studio_worker.pipeline.brand import AMBER, AZURE, GROUND, INK, LINE, MUTED, SURFACE, Talk, wrap
from studio_worker.pipeline.brand import _mark as logo_mark
from studio_worker.pipeline.captions import BOX, PADDING, Caption, Font, load_font
from studio_worker.pipeline.timeline import FPS

WIDTH, HEIGHT = 1080, 1920
MARGIN = 60

# Title strip: full width, below the phone status bar and the platform's top controls.
STRIP_TOP = 120
STRIP_PAD = 22
STRIP_FONT = 40
STRIP_LINE = 52
PROGRESS_HEIGHT = 4
TYPE_FRAMES = 30  # the title is typed within one second
CURSOR_UNTIL = 2.0
BLINK_FRAMES = 15

# Subtitles: on the camera/screen seam, or at two thirds of a camera-only frame (below
# the chin, above the platform caption area).
CAPTION_Y = {"camera": 1290, "screen_camera": 960}

# Speaker card (brand lower third): appears in two steps, leaves after three seconds.
CARD = {"camera": (MARGIN, 1440, 720, 120), "screen_camera": (MARGIN, 1640, 720, 120)}
CARD_STEPS = (0.6, 0.8)
CARD_UNTIL = 3.6

WIPE_FRAMES = 6
OUTRO_SECONDS = 1.5
OUTRO_STEPS = (0.2, 0.5)


@dataclass(frozen=True)
class Part:
    """Where this rendered piece sits in the reel and what it carries."""

    layout: str  # camera | screen_camera
    speech: float  # seconds of picture with sound
    intro: bool = True  # types the title and shows the speaker card
    wipe: bool = False  # opens with the scan-line wipe (later montage parts)
    outro: float = 0.0  # seconds of end card after the speech

    @property
    def duration(self) -> float:
        return self.speech + self.outro


@dataclass(frozen=True)
class Track:
    listing: Path  # concat demuxer list of full-frame RGBA PNGs
    progress_y: int
    max_caption_width: int
    images: int


@dataclass(frozen=True)
class _Fonts:
    strip: Font
    caption: Font
    name: Font
    detail: Font
    wordmark: Font
    event: Font

    @classmethod
    def load(cls) -> _Fonts:
        return cls(
            strip=load_font(STRIP_FONT, "SemiBold"),
            caption=load_font(),
            name=load_font(36, "SemiBold"),
            detail=load_font(26, "Regular"),
            wordmark=load_font(64, "SemiBold"),
            event=load_font(32, "Regular"),
        )


def _length(font: Font, text: str) -> float:
    return float(font.getlength(text))


def _line_height(font: Font) -> int:
    if isinstance(font, ImageFont.FreeTypeFont):
        ascent, descent = font.getmetrics()
        return int(ascent + descent)
    return int(getattr(font, "size", 16))


class _Painter:
    def __init__(self, title: str, talk: Talk, captions: Sequence[Caption], part: Part) -> None:
        self.fonts = _Fonts.load()
        self.part = part
        self.captions = captions
        self.talk = talk
        prompt = _length(self.fonts.strip, "> ")
        self.title = wrap(title.lower(), self.fonts.strip, WIDTH - 2 * MARGIN - prompt - 24, 2)
        self.title_chars = sum(len(line) for line in self.title)
        lines = max(len(self.title), 1)
        self.strip_height = 2 * STRIP_PAD + lines * STRIP_LINE + PROGRESS_HEIGHT
        self.progress_y = STRIP_TOP + self.strip_height - PROGRESS_HEIGHT

    # --- state: what is visible at a frame; equal states share one image -------------

    def state(self, frame: int) -> Hashable:
        t = frame / FPS
        part = self.part
        if part.outro and t >= part.speech:
            local = t - part.speech
            step = sum(local >= s for s in OUTRO_STEPS)
            return ("outro", step, step == 2 and int(local * FPS) // BLINK_FRAMES % 2 == 0)
        typed, cursor = self.title_chars, False
        if part.intro:
            typed = min(self.title_chars, math.ceil((frame + 1) * self.title_chars / TYPE_FRAMES))
            cursor = t < CURSOR_UNTIL and (
                typed < self.title_chars or frame // BLINK_FRAMES % 2 == 0
            )
        card = 0
        if part.intro and self.talk.speaker and t < CARD_UNTIL:
            card = sum(t >= s for s in CARD_STEPS)
        wipe = frame if part.wipe and frame < WIPE_FRAMES else None
        return (typed, cursor, card, wipe, self._caption_state(t))

    def _caption_state(self, t: float) -> tuple[int, int] | None:
        for index, caption in enumerate(self.captions):
            if caption.start <= t < caption.end:
                spoken = sum(1 for time in caption.times if time <= t + 1e-6)
                return index, max(spoken, 1)
        return None

    def change_frames(self) -> list[int]:
        """Every frame at which the state may change (a superset is fine)."""
        frames = {0, *range(min(TYPE_FRAMES, 2 * FPS) + 1)}
        frames.update(range(0, int(CURSOR_UNTIL * FPS) + 1, BLINK_FRAMES))
        frames.add(int(CURSOR_UNTIL * FPS))
        frames.update(round(s * FPS) for s in (*CARD_STEPS, CARD_UNTIL))
        frames.update(range(WIPE_FRAMES + 1))
        for caption in self.captions:
            frames.update(round(time * FPS) for time in caption.times)
            frames.update((round(caption.start * FPS), round(caption.end * FPS)))
        if self.part.outro:
            start = round(self.part.speech * FPS)
            frames.update(start + round(s * FPS) for s in (0, *OUTRO_STEPS))
            frames.update(range(start, round(self.part.duration * FPS), BLINK_FRAMES))
        total = round(self.part.duration * FPS)
        return sorted(f for f in frames if 0 <= f < total)

    # --- drawing --------------------------------------------------------------------

    def draw(self, state: Hashable) -> Image.Image:
        image = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        if not isinstance(state, tuple):
            raise TypeError("unexpected track state")
        if state[0] == "outro":
            self._outro(image, draw, int(state[1]), bool(state[2]))
            return image
        typed, cursor, card, wipe, caption = state
        if caption is not None:
            self._caption(draw, self.captions[caption[0]], caption[1])
        if card:
            self._card(draw, card)
        if wipe is not None:
            line = round((wipe + 1) * HEIGHT / (WIPE_FRAMES + 1))
            draw.rectangle((0, line, WIDTH, HEIGHT), fill=(*GROUND, 255))
            draw.rectangle((0, line, WIDTH, line + 3), fill=(*AZURE, 255))
        self._strip(draw, typed, cursor)
        return image

    def caption_box(self, caption: Caption) -> tuple[int, int, list[float]]:
        """Box width, height and the x of every token, laid out for the whole phrase."""
        font = self.fonts.caption
        space = _length(font, " ")
        widths = [_length(font, token) for token, _ in caption.tokens]
        text_width = sum(widths) + space * max(len(widths) - 1, 0)
        xs: list[float] = []
        x = (WIDTH - text_width) / 2
        for width in widths:
            xs.append(x)
            x += width + space
        return int(text_width) + 2 * PADDING, _line_height(font) + 2 * PADDING, xs

    def _caption(self, draw: ImageDraw.ImageDraw, caption: Caption, spoken: int) -> None:
        font = self.fonts.caption
        width, height, xs = self.caption_box(caption)
        top = CAPTION_Y[self.part.layout] - height // 2
        left = (WIDTH - width) // 2
        # The box has the size of the whole phrase, so words never shift as they appear.
        draw.rectangle((left, top, left + width - 1, top + height - 1), fill=BOX)
        line_height = _line_height(font)
        for index, ((token, keyword), x) in enumerate(zip(caption.tokens, xs, strict=True)):
            if index >= spoken:
                break
            y = top + PADDING
            if index == spoken - 1:
                pad = 6
                draw.rectangle(
                    (
                        x - pad,
                        y - pad + 4,
                        x + _length(font, token) + pad,
                        y + line_height + pad - 4,
                    ),
                    fill=(*AZURE, 255),
                )
                draw.text((x, y), token, font=font, fill=(*GROUND, 255))
            else:
                draw.text((x, y), token, font=font, fill=(*(AZURE if keyword else INK), 255))

    def _strip(self, draw: ImageDraw.ImageDraw, typed: int, cursor: bool) -> None:
        if not self.title:
            return
        font = self.fonts.strip
        top = STRIP_TOP
        draw.rectangle((0, top, WIDTH, self.progress_y - 1), fill=(*SURFACE, 235))
        draw.rectangle((0, top, WIDTH, top), fill=(*LINE, 255))
        # The progress trace runs along this bottom line (FFmpeg draws the signal).
        draw.rectangle(
            (0, self.progress_y, WIDTH, self.progress_y + PROGRESS_HEIGHT - 1), fill=(*LINE, 255)
        )
        prompt = _length(font, "> ")
        left = MARGIN
        y = top + STRIP_PAD
        draw.text((left, y), ">", font=font, fill=(*AZURE, 255))
        remaining = typed
        end_x, end_y = left + prompt, y
        for line in self.title:
            shown = line[: max(remaining, 0)]
            remaining -= len(line)
            draw.text((left + prompt, y), shown, font=font, fill=(*INK, 255))
            if shown:
                end_x, end_y = left + prompt + _length(font, shown), y
            if remaining <= 0:
                break
            y += STRIP_LINE
        if cursor:
            draw.rectangle(
                (end_x + 6, end_y + 6, end_x + 28, end_y + STRIP_FONT + 4), fill=(*AZURE, 255)
            )

    def _card(self, draw: ImageDraw.ImageDraw, step: int) -> None:
        x, y, width, height = CARD[self.part.layout]
        draw.rectangle(
            (x, y, x + width - 1, y + height - 1), fill=(*SURFACE, 255), outline=(*LINE, 255)
        )
        inner = width - 48
        name = wrap(self.talk.speaker, self.fonts.name, inner, 1)
        if name:
            draw.text((x + 24, y + 16), name[0], font=self.fonts.name, fill=(*INK, 255))
        if step >= 2 and self.talk.title:
            detail = wrap(self.talk.title, self.fonts.detail, inner, 1)
            if detail:
                draw.text((x + 24, y + 68), detail[0], font=self.fonts.detail, fill=(*MUTED, 255))

    def _outro(
        self, image: Image.Image, draw: ImageDraw.ImageDraw, step: int, cursor: bool
    ) -> None:
        draw.rectangle((0, 0, WIDTH, HEIGHT), fill=(*GROUND, 255))
        mark = logo_mark(8)
        x = MARGIN + 40
        y = 760
        image.paste(mark, (x, y), mark)
        if step >= 1:
            font = self.fonts.wordmark
            text_x = x + mark.width + 40
            text_y = y + (mark.height - 64) / 2 - 8
            draw.text((text_x, text_y), "bastlírna", font=font, fill=(*INK, 255))
            draw.text((text_x + _length(font, "bastlírna"), text_y), "_ostrava", font=font,
                      fill=(*AZURE, 255))  # fmt: skip
        if step >= 2:
            font = self.fonts.event
            line_y = y + mark.height + 72
            draw.text((x, line_y), "[ok]", font=font, fill=(*AZURE, 255))
            line_x = x + _length(font, "[ok] ")
            event = self.talk.event + (", " if self.talk.event and self.talk.date else "")
            if event:
                draw.text((line_x, line_y), event, font=font, fill=(*MUTED, 255))
                line_x += _length(font, event)
            if self.talk.date:
                # Amber only for the date (brand manual).
                draw.text((line_x, line_y), self.talk.date, font=font, fill=(*AMBER, 255))
                line_x += _length(font, self.talk.date)
            if cursor:
                draw.rectangle(
                    (line_x + 8, line_y + 4, line_x + 26, line_y + 40), fill=(*AZURE, 255)
                )


def render_track(
    folder: Path,
    *,
    title: str,
    talk: Talk,
    captions: Sequence[Caption],
    part: Part,
    check: Callable[[], None] = lambda: None,
) -> Track:
    """Draw every distinct state once and list them with their durations."""
    painter = _Painter(title, talk, captions, part)
    total = round(part.duration * FPS)
    spans: list[tuple[int, Hashable]] = []
    for frame in painter.change_frames():
        state = painter.state(frame)
        if not spans or spans[-1][1] != state:
            spans.append((frame, state))
    lines: list[str] = []
    images: dict[Hashable, str] = {}
    for index, (frame, state) in enumerate(spans):
        check()
        name = images.get(state)
        if name is None:
            name = f"track-{len(images):04d}.png"
            painter.draw(state).save(folder / name, compress_level=1)
            images[state] = name
        until = spans[index + 1][0] if index + 1 < len(spans) else total
        lines += [f"file '{name}'", f"duration {(until - frame) / FPS:.6f}"]
    # The concat demuxer applies the last duration only when the file is listed again.
    lines.append(lines[-2])
    listing = folder / "track.txt"
    listing.write_text("\n".join(lines) + "\n", encoding="utf-8")
    widths = [painter.caption_box(c)[0] for c in captions]
    return Track(listing, painter.progress_y, max(widths, default=0), len(images))


def progress_filter(layer: str, track: Track, *, offset: float, total: float, until: float) -> str:
    """Azure signal along the strip's bottom line, growing in 8 px steps over the reel."""
    width = WIDTH
    x = f"floor(min((t+{offset:.6f})/{max(total, 1e-6):.6f},1)*{width}/8)*8-{width}"
    return (
        f"color=c=0x2FD6FF:s={width}x{PROGRESS_HEIGHT}:r={FPS}[signal];"
        f"[{layer}][signal]overlay=x='{x}':y={track.progress_y}:eval=frame:shortest=1"
        f":enable='lt(t,{until:.6f})'"
    )
