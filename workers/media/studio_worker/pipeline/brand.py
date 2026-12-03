"""Stage brand: intro, outro and the speaker's lower third for the lecture video.

Everything is drawn with Pillow in IBM Plex Mono and encoded with FFmpeg, so the result
is identical on every machine and needs no browser. The look applies docs/brand.md
(terminal window frame, step-based typing of `> ./bastlirna --mesto=ostrava`, lowercase
title, amber only for the date, lockup in the outro, #0B1219 card with a 1 px #1C5A72
frame); it is **Derived** and awaits approval on a sample (PLAN.md Q11).
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

from studio_worker.pipeline.captions import Font, load_font
from studio_worker.pipeline.composition import HEIGHT, WIDTH, load_layout
from studio_worker.pipeline.inputs import recording_profile
from studio_worker.pipeline.media import ffmpeg
from studio_worker.pipeline.services import StageServices
from studio_worker.pipeline.timeline import FPS
from studio_worker.pipeline.workdir import read_manifest, work_dir, write_manifest
from studio_worker.runtime.stages import StageContext

GROUND = (0x05, 0x08, 0x0C)
SURFACE = (0x0B, 0x12, 0x19)
LINE = (0x1C, 0x5A, 0x72)
AZURE = (0x2F, 0xD6, 0xFF)
AMBER = (0xF3, 0xB2, 0x1B)
INK = (0xF0, 0xF1, 0xED)
MUTED = (0xA9, 0xB3, 0xBF)

PROMPT = "./bastlirna --mesto=ostrava"
INTRO_SECONDS = 4.0
OUTRO_SECONDS = 3.0
WINDOW = (96, 96, WIDTH - 96, HEIGHT - 96)  # left, top, right, bottom
BAR = 48  # title bar and status line height
PAD = 64

# Logo mark from the brand manual: 16x16 chip with an etched "b" and an amber pin 1.
MARK = (
    "................",
    "................",
    "...aaaaaaaaaa...",
    "...aaaaaaaaya...",
    "...aa..aaaaaa...",
    ".aaaa..aaaaaaaa.",
    "...aa..aaaaaa...",
    "...aa.....aaa...",
    ".aaaa..aa..aaaa.",
    "...aa..aa..aa...",
    "...aa..aa..aa...",
    ".aaaa.....aaaaa.",
    "...aaaaaaaaaa...",
    "...aaaaaaaaaa...",
    "................",
    "................",
)


@dataclass(frozen=True)
class Talk:
    title: str
    speaker: str
    event: str
    date: str


@dataclass(frozen=True)
class Fonts:
    prompt: Font
    title: Font
    speaker: Font
    detail: Font
    label: Font
    title_size: int

    @classmethod
    def load(cls, title_size: int = 72) -> Fonts:
        return cls(
            title_size=title_size,
            prompt=load_font(32, "Regular"),
            title=load_font(title_size, "SemiBold"),
            speaker=load_font(36, "Medium"),
            detail=load_font(28, "Regular"),
            label=load_font(20, "Regular"),
        )


def czech_date(value: str) -> str:
    parsed = date.fromisoformat(value)
    return f"{parsed.day}. {parsed.month}. {parsed.year}"


def _width(font: Font, text: str) -> float:
    return float(font.getlength(text))


def wrap(text: str, font: Font, width: float, max_lines: int) -> list[str]:
    """Greedy word wrap; the last line ends with an ellipsis when text is left over."""
    lines: list[str] = []
    words = text.split()
    current = ""
    while words:
        candidate = f"{current} {words[0]}".strip()
        if _width(font, candidate) <= width:
            current = candidate
            words.pop(0)
            continue
        if not current:  # one word longer than the line
            current = words.pop(0)
        lines.append(current)
        current = ""
        if len(lines) == max_lines:
            break
    if current and len(lines) < max_lines:
        lines.append(current)
    if words or (lines and _width(font, lines[-1]) > width):
        last = lines[-1] if lines else ""
        while last and _width(font, last + "…") > width:
            last = last[:-1].rstrip()
        lines[-1:] = [last + "…"]
    return lines


def _window(draw: ImageDraw.ImageDraw, fonts: Fonts, label: str, status: str) -> None:
    left, top, right, bottom = WINDOW
    draw.rectangle((left, top, right, bottom), fill=SURFACE, outline=LINE, width=1)
    draw.line((left, top + BAR, right, top + BAR), fill=LINE, width=1)
    draw.line((left, bottom - BAR, right, bottom - BAR), fill=LINE, width=1)
    for index in range(3):
        x = left + 24 + index * 20
        draw.rectangle((x, top + 18, x + 11, top + 29), outline=LINE, width=1)
    draw.text((left + 104, top + 13), label, font=fonts.label, fill=MUTED)
    draw.text((left + 24, bottom - BAR + 13), status, font=fonts.label, fill=MUTED)


def _cursor(draw: ImageDraw.ImageDraw, x: float, y: float, height: int) -> None:
    draw.rectangle((x + 6, y + 4, x + 6 + height * 0.55, y + height), fill=AZURE)


def _prompt(draw: ImageDraw.ImageDraw, fonts: Fonts, y: float, typed: str, cursor: bool) -> None:
    x = WINDOW[0] + PAD
    draw.text((x, y), "> " + typed, font=fonts.prompt, fill=AZURE)
    if cursor:
        _cursor(draw, x + _width(fonts.prompt, "> " + typed), y, 32)


def _canvas() -> tuple[Image.Image, ImageDraw.ImageDraw]:
    image = Image.new("RGB", (WIDTH, HEIGHT), GROUND)
    return image, ImageDraw.Draw(image)


def _fit_title(talk: Talk, width: float) -> tuple[Fonts, list[str]]:
    """The largest display size at which the lowercase title fits in three lines."""
    for size in (72, 64, 56):
        fonts = Fonts.load(size)
        lines = wrap(talk.title.lower(), fonts.title, width, 3)
        if not lines[-1].endswith("…"):
            return fonts, lines
    fonts = Fonts.load(48)
    return fonts, wrap(talk.title.lower(), fonts.title, width, 3)


Frame = tuple[Image.Image, float]


def intro_frames(talk: Talk) -> list[Frame]:
    """Typing in steps, then title, speaker and event revealed line by line."""
    content = WINDOW[2] - WINDOW[0] - 2 * PAD
    fonts, title_lines = _fit_title(talk, content)
    prompt_y = WINDOW[1] + BAR + PAD
    status = "[ok] ostravská_bastlírna"

    def frame(typed: str, cursor: bool, reveal: int) -> Image.Image:
        image, draw = _canvas()
        _window(draw, fonts, "prednaska.sh", status if reveal >= 3 else "")
        _prompt(draw, fonts, prompt_y, typed, cursor and reveal == 0)
        y = prompt_y + 96
        if reveal >= 1:
            line_height = fonts.title_size
            for line in title_lines:
                draw.text((WINDOW[0] + PAD, y), line, font=fonts.title, fill=INK)
                y += line_height
        y += 32
        if reveal >= 2:
            draw.text((WINDOW[0] + PAD, y), talk.speaker, font=fonts.speaker, fill=INK)
        y += 56
        if reveal >= 3:
            x = WINDOW[0] + PAD
            event = f"{talk.event}, "
            draw.text((x, y), event, font=fonts.detail, fill=MUTED)
            draw.text((x + _width(fonts.detail, event), y), talk.date, font=fonts.detail,
                      fill=AMBER)  # fmt: skip
        if reveal >= 3 and cursor:
            _cursor(draw, WINDOW[0] + PAD - 6, WINDOW[3] - BAR - PAD - 32, 32)
        return image

    step = 2 / FPS
    frames: list[Frame] = [(frame("", True, 0), 0.3)]
    for end in range(3, len(PROMPT) + 3, 3):
        frames.append((frame(PROMPT[:end], True, 0), step))
    frames.append((frame(PROMPT, True, 0), 0.2))
    frames += [(frame(PROMPT, False, 1), 0.3), (frame(PROMPT, False, 2), 0.3)]
    elapsed = sum(seconds for _, seconds in frames)
    blink = False
    while elapsed < INTRO_SECONDS - 1e-9:
        seconds = min(0.5, INTRO_SECONDS - elapsed)
        blink = not blink
        frames.append((frame(PROMPT, blink, 3), seconds))
        elapsed += seconds
    return frames


def _mark(scale: int) -> Image.Image:
    image = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    for y, row in enumerate(MARK):
        for x, cell in enumerate(row):
            if cell != ".":
                image.putpixel((x, y), (*(AMBER if cell == "y" else AZURE), 255))
    # Integer scaling with nearest neighbour only (brand manual).
    return image.resize((16 * scale, 16 * scale), Image.Resampling.NEAREST)


def outro_frames(talk: Talk) -> list[Frame]:
    """Logo lockup, then the event line; the cursor blinks until the end."""
    fonts = Fonts.load()
    wordmark = load_font(72, "SemiBold")
    mark = _mark(10)

    def frame(reveal: int, cursor: bool) -> Image.Image:
        image, draw = _canvas()
        _window(draw, fonts, "konec.sh", "[ok] záznam uložen" if reveal >= 2 else "")
        x = WINDOW[0] + PAD
        y = WINDOW[1] + BAR + PAD + 40
        image.paste(mark, (x, y), mark)
        if reveal >= 1:
            text_y = y + (mark.height - 72) / 2 - 8
            text_x = x + mark.width + 48
            draw.text((text_x, text_y), "ostravská", font=wordmark, fill=INK)
            draw.text((text_x + _width(wordmark, "ostravská"), text_y), "_bastlírna",
                      font=wordmark, fill=AZURE)  # fmt: skip
        if reveal >= 2:
            line_y = y + mark.height + 80
            event = f"{talk.event}, "
            draw.text((x, line_y), event, font=fonts.detail, fill=MUTED)
            draw.text((x + _width(fonts.detail, event), line_y), talk.date, font=fonts.detail,
                      fill=AMBER)  # fmt: skip
            if cursor:
                _cursor(draw, x - 6, line_y + 72, 32)
        return image

    frames: list[Frame] = [(frame(0, False), 0.3), (frame(1, False), 0.4)]
    elapsed = 0.7
    blink = False
    while elapsed < OUTRO_SECONDS - 1e-9:
        seconds = min(0.5, OUTRO_SECONDS - elapsed)
        blink = not blink
        frames.append((frame(2, blink), seconds))
        elapsed += seconds
    return frames


def lower_third(talk: Talk, width: int, height: int) -> Image.Image:
    """Speaker card: #0B1219 with a 1 px frame, name in ink, title in muted."""
    image = Image.new("RGBA", (width, height), (*SURFACE, 255))
    draw = ImageDraw.Draw(image)
    draw.rectangle((0, 0, width - 1, height - 1), outline=LINE, width=1)
    name_size, title_size = (28, 20) if width >= 600 else (24, 18)
    name_font = load_font(name_size, "SemiBold")
    title_font = load_font(title_size, "Regular")
    inner = width - 48
    name = wrap(talk.speaker, name_font, inner, 1)[0]
    draw.text((24, 18), name, font=name_font, fill=INK)
    max_lines = 1 if width >= 600 else 2
    y = 18 + name_size + 14
    for line in wrap(talk.title, title_font, inner, max_lines):
        draw.text((24, y), line, font=title_font, fill=MUTED)
        y += title_size + 6
    return image


def encode(ctx: StageContext, frames: Sequence[Frame], folder: Path, name: str) -> Path:
    """Still frames with durations → H.264 MP4 at the render frame rate."""
    folder.mkdir(parents=True, exist_ok=True)
    listing = folder / f"{name}.txt"
    lines: list[str] = []
    for index, (image, seconds) in enumerate(frames):
        path = folder / f"{name}-{index:03d}.png"
        image.save(path)
        lines += [f"file '{path.name}'", f"duration {seconds:.6f}"]
    # The concat demuxer needs the last file repeated for its duration to apply.
    lines.append(f"file '{name}-{len(frames) - 1:03d}.png'")
    listing.write_text("\n".join(lines) + "\n", encoding="utf-8")
    total = sum(seconds for _, seconds in frames)
    output = folder / f"{name}.mp4"
    ffmpeg(
        ctx, "-f", "concat", "-safe", "0", "-i", str(listing),
        "-vf", f"fps={FPS},format=yuv420p", "-c:v", "libx264", "-preset", "veryfast",
        "-crf", "18", "-t", f"{total:.6f}", str(output), log_name=f"brand-{name}",
    )  # fmt: skip
    return output


def talk_of(data: dict[str, Any]) -> Talk:
    return Talk(
        title=str(data.get("talkTitle") or ""),
        speaker=str(data.get("speakerName") or ""),
        event=str(data.get("eventName") or ""),
        date=czech_date(str(data["eventDate"])) if data.get("eventDate") else "",
    )


def brand(ctx: StageContext, _services: StageServices) -> None:
    _, data = recording_profile(ctx)
    talk = talk_of(data)
    folder = work_dir(ctx.workspace) / "brand"
    folder.mkdir(exist_ok=True)
    for stale in folder.glob("*"):
        stale.unlink()
    encode(ctx, intro_frames(talk), folder, "intro")
    ctx.check_cancelled()
    encode(ctx, outro_frames(talk), folder, "outro")
    probe_data = read_manifest(ctx.workspace, "probe.json")
    roles = [role for role in ("screen", "camera", "video") if role in probe_data["sources"]]
    spec = load_layout(ctx.workspace, roles).get("lower_third")
    if spec:
        _, _, width, height = (int(value) for value in spec["box"])
        lower_third(talk, width, height).save(folder / "lower_third.png")
    write_manifest(ctx.workspace, "brand.json", {
        "version": 1,
        "intro_seconds": INTRO_SECONDS,
        "outro_seconds": OUTRO_SECONDS,
        "lower_third": bool(spec),
        "derived_rules": "docs/brand.md (awaiting approval on a sample, PLAN.md Q11)",
    })  # fmt: skip
