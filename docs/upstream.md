# Upstream: pehapkari/agent-cut

| Field | Value |
| --- | --- |
| Repository | https://github.com/pehapkari/agent-cut |
| Inspected revision | `dcabc72` (2026-11-28) |
| License file upstream | None (`license: null` on GitHub, `pipeline/remotion/package.json` is `UNLICENSED`) |
| Relationship | **Inspiration only.** No upstream code is copied, vendored or linked. |

## Decision (2026-11-28)

The maintainer decided that agent-cut serves only as a design reference for the pipeline. Studio implements its own Python stages. The Rust `pk` CLI/TUI is not reused or reimplemented; SQLite and the web UI replace it.

## What is taken as reference

Ideas and documented behavior from the upstream README and docs, re-expressed in Studio's own code:

- Stage order: join, probe, proxy, audio cleanup, sync, transcript, edit plan, highlights, reels, check, layout, brand, metadata.
- One time axis: `main_audio_time = source_time + offset`, with linear drift fit.
- Audio-correlation sync with visual fallback for silent screen recordings.
- Loudness normalization target (−14 LUFS, −1 dBTP) and latency compensation of filters.
- Word-level transcript shape and editorial file concepts (cuts with reasons, highlight candidates, teaser sentences, subtitle fixes, chapters).
- Editorial rule: Q&A is cut by default; the speaker's closing thanks stay.

Studio's own JSON Schemas live in `packages/contracts` and are not required to stay byte-compatible with upstream.

## What is not used

- Any source file, Remotion template or schema file from the repository.
- pehapkari branding: elephant illustrations, purple palette, Hagrid font, `slon.md` voice.
- macOS-specific tooling (VideoToolbox, mlx-whisper, Homebrew, arm64 ffmpeg download).
- The Rust `pk` tool and the local Apache event hub.

## Attribution

README and `docs/architecture.md` credit agent-cut as the inspiration for the pipeline design.
