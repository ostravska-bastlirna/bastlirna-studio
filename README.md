# Bastlírna Studio

Internal postproduction tool for Ostravská Bastlírna meetup recordings: upload camera, microphone and screen recordings, process them on a self-hosted worker, review AI suggestions and render the final lecture video, reels, subtitles and metadata.

> Status: early development. Only what is listed under "Implemented" exists; nothing can be deployed yet.

## How it works

From the upload to the outputs. The web app only stores data and shows progress; every media and AI step runs in the Python worker, one stage at a time, taken from the SQLite queue.

```mermaid
flowchart TD
    browser["Organizer's browser<br/>tus-js-client, resumable"] -->|"upload through the web app's /files proxy"| tusd["tusd"]
    tusd --> s3[("RustFS<br/>S3 object storage")]
    web["Next.js web app<br/>Cloudflare Access, organizer allowlist"] -->|"recording and stage plan"| db[("SQLite queue<br/>shared by web and worker")]
    db --> ingest

    subgraph worker["Python worker (workers/media)"]
        ingest["ingest · join · probe · proxy<br/>FFmpeg, FFprobe"] --> audio["audio<br/>FFmpeg afftdn denoise, two-pass loudnorm"]
        audio --> sync["sync<br/>NumPy: offset and clock drift of camera and screen"]
        sync --> transcript["transcript<br/>faster-whisper"]
        transcript --> ai["ai_editorial<br/>Ollama, local LLM: cuts, clips, chapters, YouTube texts"]
        ai --> plan["edit_plan<br/>AI cuts plus pause shortening"]
        plan --> highlights["highlights<br/>clip candidates validated against the transcript"]
        highlights --> previews["previews<br/>half-size reels, FFmpeg plus Pillow subtitles"]
    end

    previews --> review{"review in the web app<br/>automatic mode skips it only when the gate finds no doubt"}
    review --> layout["layout<br/>composition, confirmed sync"]
    layout --> brand["brand<br/>intro, outro, lower third: Pillow plus FFmpeg"]
    brand --> render["render<br/>FFmpeg per kept segment, concat: 1080p MP4 with chapters"]
    render --> reels["reels<br/>FFmpeg 1080x1920, burned-in subtitles"]
    reels --> check["check<br/>automatic quality gate"]
    check --> metadata["metadata<br/>SRT, VTT, plain transcript, YouTube chapters"]
    metadata --> persist["persist<br/>outputs with checksums"]
    persist --> s3
```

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
- [docs/upstream.md](docs/upstream.md) — relationship to `pehapkari/agent-cut`, which inspired the pipeline design (no code reused).
