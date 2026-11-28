# Bastlírna Studio

Internal postproduction tool for Ostravská Bastlírna meetup recordings: upload camera, microphone and screen recordings, process them on a self-hosted worker, review AI suggestions and render the final lecture video, reels, subtitles and metadata.

> Status: early development. Only what is listed under "Implemented" exists; nothing can be deployed yet.

## Implemented

- pnpm workspace (`pnpm@11.6.0`, Node.js 22+) with strict TypeScript 6.0, ESLint 10, Prettier, Jest, Husky and commitlint.
- `packages/contracts`: Zod contracts, state machine and stage plan, exported to JSON Schema and Python.
- `packages/db`: SQLite migrations, migration runner and recording repository.
- `workers/media`: Python 3.12 project (uv, Ruff, strict mypy, pytest) with the SQLite job queue, the worker runtime (admission control, process-tree control, heartbeats, graceful shutdown), path containment and the RustFS storage layer. Media stages ingest, join, probe, proxy, audio (denoise, loudness), sync (offset and drift), transcript (faster-whisper) the headless final render (1080p MP4 with cuts, drift correction, intro/outro and chapters), vertical reels with burned-in subtitles, automatic checks, subtitle/chapter metadata publishing of every output to object storage with checksums, and AI editorial suggestions through Ollama (cuts, clips, chapters, YouTube texts) with strict validation and an automatic-mode gate are implemented and tested on synthetic recordings; not yet on a real talk.
- `docker-compose.yml`: dedicated RustFS on an internal network with enforced limits (`compose.dev.yaml` publishes it on loopback for local development).

## Planned

Web app, uploads, the remaining AI suggestions (teaser, social copy, article), the remaining media stages (edit plan, face-tracked layout, branding), review, deployment and monitoring. See [PLAN.md](PLAN.md) and [TODO.md](TODO.md).

## Local development

Requirements: Node.js 22+, pnpm (the pinned version is selected automatically), uv, Python 3.12, FFmpeg with FFprobe (media tests skip without them), and Docker for the storage integration tests.

```bash
pnpm install --frozen-lockfile
```

```bash
cd workers/media && uv sync --frozen
```

Run every check:

```bash
pnpm check
```

## Documentation

- [AGENTS.md](AGENTS.md) — project rules for coding agents (extends the [central template](https://github.com/TurniXXD/agents-md/blob/main/AGENTS.md)).
- [PLAN.md](PLAN.md), [TODO.md](TODO.md) — plan and tasks.
- [docs/discovery.md](docs/discovery.md) — feasibility findings.
- [docs/brand.md](docs/brand.md) — Bastlírna brand rules applied in Studio.
- [docs/upstream.md](docs/upstream.md) — relationship to `pehapkari/agent-cut`, which inspired the pipeline design (no code reused).
