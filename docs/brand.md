# Bastlírna Ostrava brand rules for Studio

> Source: Zemiro brand manual, project "Bastlírna Ostrava", version 9 (updated 2026-11-14), read 2026-11-28 through the Zemiro MCP server.
> Section paths in brackets point to the source, e.g. `[visual.colors]`. Anything marked **Derived** is not in the manual; it is Studio's application of the rules and needs organizer approval.

## Colors `[visual.colors]`

| Token | Hex | Role | Usage |
| --- | --- | --- | --- |
| `background` | `#05080C` | Background | Main background, dominant color |
| `surface` | `#0B1219` | Surface | Cards, editor/terminal windows |
| `primary` | `#2FD6FF` | Primary | Links, prompt, buttons, `_ostrava` in the wordmark |
| `accent` | `#6FE4FF` | Accent | Hover and active states |
| `border` | `#1C5A72` | Border | Lines, frames, grid, inactive elements. Never for text |
| `secondary` | `#F3B21B` | Secondary | Sparingly, only the most important information (date and time) |
| `foreground` | `#F0F1ED` | Text | Headings and body text |
| `muted` | `#A9B3BF` | Muted | Labels, metadata, status lines |

Additional grade colors for imagery: dark azure `#0F3D4F`, dark amber (no hex given) `[visual.imagery.lightingAndColorGrade]`. Green is forbidden as an accent `[visual.imagery.dontList]`.

## Typography `[visual.typography]`

IBM Plex Mono only (SIL OFL `[governance.copyright]`).

| Role | Size | Weight | Line height | Notes |
| --- | --- | --- | --- | --- |
| Display | 48–120 px | 500, 600 | 0.95 | Lowercase, tracking about −0.06 to −0.07 em |
| Section headings | 24–40 px | 500 | 1.1 | Sentence case or lowercase, `[01]` numbering |
| Body | 16–18 px | 400 | 1.6 | `#F0F1ED`, secondary `#A9B3BF` |
| Terminal and labels | 12–14 px | 400, 500 | 1.4 | Prompts `>` `$`, status `[ok]`, file names |

Minimum text 16 px, labels 12 px `[visual.accessibility.textMinimums]`. No eyebrow labels `[voice.grammarAndSpelling]`.

## Layout `[visual.layout]`

- Spacing base 8 px: 8, 16, 24, 32, 48, 64, 96, 128.
- Border radius 0 everywhere.
- No shadows or glow; depth only through 1 px `#1C5A72` lines and `#0B1219` surfaces.
- Low density, one main message per composition; subtle 48 px grid on black.
- Framing as an editor/terminal window: title bar with three squares, file label, status line `[ok] …` `[visual.imagery.composition]`.
- Icons: pixel or 1–2 px line icons in azure, no fills `[visual.imagery.iconography]`.

## Logo `[visual.logo]`

- Mark: 16×16 pixel chip with an etched "b" and an amber pin-1 marker. Lockup: mark + wordmark `bastlírna_ostrava` in IBM Plex Mono (`bastlírna` `#F0F1ED`, `_ostrava` `#2FD6FF`).
- Placement top-left or as a standalone avatar. Clear space at least 2 grid pixels (1/8 of the mark width).
- Minimum 16 px, recommended 32 px or more; integer scaling only, nearest neighbour.
- Only on `#05080C` or `#0B1219`; monochrome azure or amber versions allowed. Never on light or busy backgrounds, no recoloring, rotation, shadows or gradients.
- Assets: `logo-mark-1024.png` (primary), `logo-mark-transparent.svg`, `logo-lockup.png` (current azure versions). Zemiro also keeps old green versions marked "[staré, zelené]" — do not use.

## Imagery `[visual.imagery]`

- Photos are converted to dithered pixel art (Bayer 4×4) in the brand palette; no natural color photos in graphics.
- Do: editor/terminal frames, PCB and chip decoration, prompt on top with a large lowercase headline, amber only for the key fact.
- Don't: green, gradients, shadows, glow, blur, stock photos, neon cyberpunk, rounded soft cards, generated robots or brains, other fonts.

## Motion and accessibility `[visual.accessibility]`

- Step-based terminal animations (typing, line-by-line reveal, scan line, signal along a trace, blinking LED, cursor after typing). No smooth floats or parallax. Respect `prefers-reduced-motion`, no fast flashing.
- WCAG 2.2 AA; meaning never by color alone. Alt text in Czech, factual; decorative traces have empty alt.

## Voice `[voice]`

- Czech only, informal "ty", short sentences, active voice, few exclamation marks, no marketing pathos.
- "Bastlírna Ostrava" in text, `bastlírna_ostrava` only in the wordmark and terminal elements.
- Emoji sparingly or not at all, never as bullets; use terminal elements instead.
- Banned terms: revoluční, unikátní, jedinečný, světová úroveň, neopakovatelná příležitost, nenech si ujít, exkluzivní, inovativní ekosystém, hub, networking event, game-changer, budoucnost je tady.
- Never invent member counts, partners, sponsors, quotes, achievements, dates or the Discord link `[governance.prohibitedClaims]`.
- Hashtags (0–5): `#bastlirna #ostrava #maker #3dtisk #hardware #bastleni #diy` `[social]`.

## Governance `[governance]`

- Every piece of content is approved by an organizer before publishing; nothing is published automatically. Studio matches this: it generates drafts only.
- People in photos and authors of shown projects need consent; authors are credited.

## Application in Studio

| Surface | Rule source | Studio application |
| --- | --- | --- |
| Web UI | colors, typography, layout | **Approved 2026-11-29 on the processing screen:** Tailwind tokens from the table above, radius 0, IBM Plex Mono (self-hosted), no shadows, terminal frames, circuit-trace progress with step animations. **Deviation by owner decision:** no 48 px background grid in the app. **Derived 2026-12-03 (owner request, awaits approval):** the sticky status bar takes a solid background by the most serious state, with `#05080C` text and the text tags kept: azure `#2FD6FF` while work runs, waits or awaits review; amber `#F3B21B` after a failure; red `#FF6B5E` (`--color-alarm`, not in the manual) once the same stage failed again after a retry. |
| Editorial AI output | voice, governance | Prompt includes tone and banned terms; validator rejects banned terms and emoji bullets; all outputs are drafts for review |
| Thumbnails and social graphics | imagery, logo | **Derived:** terminal window frame, dithered speaker frame, lowercase title, amber only for the date |
| Intro and outro | motion, logo | **Derived:** 4 s intro in a terminal window (three squares, file label, status line): step-based typing of `> ./bastlirna --mesto=ostrava`, then the lowercase title, speaker and event line with the date in amber, blinking cursor. 3 s outro: 16×16 mark scaled ×10 (nearest neighbour) with the `ostravská_bastlírna` lockup and the event line. Silent. Implemented in `workers/media/studio_worker/pipeline/brand.py`; awaits approval on a sample |
| Lower thirds and speaker cards | typography, layout | **Derived:** `#0B1219` card with 1 px `#1C5A72` frame, name in `#F0F1ED` (SemiBold), title in `#A9B3BF`, for the first 8 s after the intro: under the camera in the screen layout (384×120), bottom left in the camera layout (720×120) |
| Reel subtitles and layout | typography, contrast, motion | **Approved 2026-11-28 on a sample:** camera on top, screen below, subtitles in IBM Plex Mono SemiBold `#F0F1ED` on a `#05080C` box, keywords in `#2FD6FF` (amber reserved for dates). **Derived 2026-12-03 (owner request, awaits approval on a rendered reel):** one-line phrases of at most four words that break at punctuation, revealed word by word with the current word in a `#2FD6FF` block; at 1120 px with a screen and 1360 px of a camera-only frame (moved down at the owner’s request on 2026-12-03, below the face). Full-width `#0B1219` title strip at 120 px typing `> title` in lowercase with a block cursor; its bottom line is the progress trace (`#1C5A72` track, `#2FD6FF` signal in 8 px steps). Speaker card (lower-third style, 720×120) only from 0.6 to 3.6 s; the permanent speaker bar is gone. Handheld camera stabilized with FFmpeg `deshake` and 5 % overscan. Montage parts join with direct cuts and no graphic transition (**owner decision 2026-12-03**); every reel ends with a 1.5 s logo card (mark, `ostravská_bastlírna`, `[ok]` event line, date in amber), silent. Implemented in `workers/media/studio_worker/pipeline/reel_graphics.py` |
| Video background | layout, imagery | **Derived:** plain `#05080C` (the 48 px grid is left out, like in the app, until the owner decides otherwise); screen 1440×810 framed at 48,135, camera 384×384 at 1488,135 (`pipeline/composition.py`) |

### Video wordmark correction — owner instruction, 2026-12-03

Use `ostravská_bastlírna` in all video graphics (lecture intro/outro and reel end cards): `ostravská` in text white, `_bastlírna` in azure. This explicit owner correction overrides the wordmark wording above for video graphics.

## Missing from the manual

- No video-specific rules (intro/outro length, lower thirds, subtitle style, safe zones for 16:9 and 9:16, audio branding). Everything video-related above is **Derived** and must be approved on one sample before broad use.
- No hex value for "dark amber".
- No guidance on dithering speaker photos versus showing the speaker's real video (assumption: dithering applies to still graphics only, never to the lecture video itself).
