# Bastlírna Studio

Internal postproduction tool for Ostravská Bastlírna meetup recordings: upload camera, microphone and screen recordings, process them on a self-hosted worker, review AI suggestions and render the final lecture video, reels, subtitles and metadata.

> Status: early development. Only what is listed under "Implemented" exists; nothing can be deployed yet.

## How it works

From the upload to the outputs. The web app only stores data and shows progress; every media and AI step runs in the Python worker, one stage at a time, taken from the SQLite queue.

The flow is split into three horizontal diagrams. All processing stages run in `workers/media`; review happens in the web app.

**1. Upload and queue**

```mermaid
flowchart LR
    browser["Organizer's browser<br/>resumable upload"] -->|"/files proxy"| tusd["tusd"]
    tusd --> s3[("RustFS<br/>S3 storage")]
    web["Next.js web app<br/>Cloudflare Access + allowlist"] -->|"recording + stage plan"| db[("SQLite queue")]
    db --> worker["Python worker"]
```

**2. Prepare and review**

```mermaid
flowchart LR
    ingest["ingest · join<br/>probe · proxy"] --> audio["audio"]
    audio --> sync["sync"]
    sync --> transcript["transcript"]
    transcript --> ai["ai_editorial"]
    ai --> plan["edit_plan"]
    plan --> highlights["highlights"]
    highlights --> previews["previews"]
    previews --> review{"Web review"}
```

Audio is denoised with `afftdn` and normalized with two-pass `loudnorm`. Sync corrects camera and screen offset and clock drift. The local LLM suggests cuts, clips, chapters and YouTube texts; the edit plan adds pause shortening. Highlight candidates are validated against the transcript, then rendered as half-size reel previews with subtitles. Automatic mode skips web review only when the gate finds no doubt.

New recordings default to one **best-moments montage**: short, distinct passages from across the recording joined into one 30–60 second reel. The form also offers **standalone thematic passages** and an editable output count (1–10). In sections mode, that count controls preselection; all candidate previews remain available for review. Recordings created before this setting keep their previous sections behavior.

During review or after completion, reel subtitle text can be corrected while retaining cue timing. Saving regenerates previews and returns to manual review; approve that review to replace the final exports. Older recordings without editable subtitle tracks first need “Obnovit náhledy a výběr”. “Změnit sestřih reels” changes mode/count and runs a new AI selection on the same recording, discarding subtitle edits tied to the old cuts. Completed revisions rebuild local media from retained originals and reuse the saved transcript; text-only revisions also reuse saved editorial decisions. Revision requires those originals and artifacts to remain in storage. Migration 0006 must be applied by the web app before starting the updated worker.

**3. Render and publish outputs**

```mermaid
flowchart LR
    layout["layout"] --> brand["brand"]
    brand --> render["render"]
    render --> reels["reels"]
    reels --> check["check"]
    check --> metadata["metadata"]
    metadata --> persist["persist"]
    persist --> s3[("RustFS<br/>outputs + checksums")]
```

Layout uses the confirmed sync and composition; branding adds the intro, outro and lower third. The final render joins kept segments into a 1080p MP4 with chapters. Reels are 1080×1920 with burned-in subtitles. An automatic quality gate precedes metadata generation (SRT, VTT, plain transcript and YouTube chapters) and storage with checksums.

Where the tools are used:

| Tool | Used for |
| --- | --- |
| FFmpeg, FFprobe | Probing, joining and proxies, audio cleanup and loudness, the final render, reels and the encoding of intro and outro. Run as argument arrays under the worker's process control. |
| faster-whisper | Speech to words and sentences (`transcript`). |
| Ollama | Editorial suggestions from the transcript (`ai_editorial`). The model gets no tools; everything it returns is validated. |
| Pillow | Intro, outro, lower third and reel subtitles drawn as images in IBM Plex Mono, so the output needs no browser. |
| NumPy | Offset and drift between the microphone, camera and screen (`sync`). |
| Remotion | Not used yet. PLAN.md (D5) reserves it for intro, outro and cards; today they come from Pillow and FFmpeg. |

The stage list follows `packages/contracts/src/stage.ts`. A recording runs only the stages its outputs need. With the host scheduler configured, the worker also holds a lease on the shared heavy resource while each stage runs (see [DEPLOY.md](DEPLOY.md#host-scheduler)).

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
- [docs/upstream.md](docs/upstream.md) — relationship to [pehapkari/agent-cut](https://github.com/pehapkari/agent-cut), which inspired the pipeline design (no code reused).
