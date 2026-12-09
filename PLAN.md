# Plan: Bastlírna Studio MVP

> Status: Draft
> Owner: Bastlírna Studio maintainers
> Last updated: 2026-11-28

Grounded in [docs/discovery.md](docs/discovery.md). Anything not verified in a repository or on the server is labeled as an assumption.

## Problem definition

Ostravská Bastlírna records meetup talks (camera, external microphone, optionally screen). Turning a recording into a finished lecture video, reels, subtitles and metadata is manual work. `pehapkari/agent-cut` automates most of it, but it runs only on macOS, is driven interactively by a person or Claude, ends with an FCPXML for DaVinci Resolve, and has no license. Studio must run self-hosted on a shared Linux server, survive restarts, protect the other workloads on that server, and produce a playable MP4 without DaVinci.

## Current implementation

- This repository: empty before this plan (`git status` showed no commits).
- Upstream pipeline: `pehapkari/agent-cut@dcabc72`, file-based stages `pipeline/00_join.py`…`14_index.py`, editorial JSON inputs, Remotion graphics, `pk` Rust CLI. Details and per-stage reuse matrix: [discovery §2](docs/discovery.md#2-agent-cut-reuse-assessment).
- Infrastructure conventions: the maintainer's existing self-hosted deployments (self-hosted runner with a deploy workflow in the private infrastructure repository, an external shared proxy network behind Cloudflare Tunnel + Access, enforced memory limits, an existing Grafana and Ollama). Concrete host and network details are kept in private infrastructure notes, not in this repository.

## Requirements

- R1: Organizer creates a recording with metadata, consent confirmation, processing profile (camera+mic, camera+mic+screen, single video) and requested outputs.
- R2: Multi-gigabyte files upload resumably (progress, resume, retry, cancel, size and server-side validation, explicit completion) without buffering whole files in memory.
- R3: Uploaded originals and all artifacts live in a dedicated, private RustFS bucket under `recordings/{recordingId}/…`, with references, checksums, sizes and availability in SQLite.
- R4: Processing is a persistent SQLite state machine (recording states and per-stage states) with atomic claiming, leases, heartbeats, retry from the failed stage, cancellation, timeouts and restart recovery.
- R5: A single Python worker executes Linux-compatible stages (join, probe, proxy, audio, sync, transcript, edit plan, highlights, reels, check, layout, brand, render, metadata) with bounded CPU, memory, threads and disk.
- R6: AI editorial suggestions come from Ollama through a provider interface, chunked for long transcripts, schema-constrained and validated against the transcript; failures route to review.
- R7: Review mode (default) lets the organizer accept/reject/adjust cuts and reels, correct transcript text, edit metadata, regenerate AI outputs and approve rendering. Automatic mode renders only when validation and sync confidence pass.
- R8: A deterministic headless render produces a playable MP4 (cuts, sync offsets and drift, camera/screen composition or camera-only, intro/outro, teaser, branding, normalized audio) with accurate chapter times and validated streams.
- R9: Live progress via SSE with reconnection and state recovered from the database; logs, retry and cancel from the UI.
- R10: Recording detail, archive with filters, playback with HTTP range requests, downloads, storage usage; metadata survives retention cleanup.
- R11: Admission control and retention protect host CPU, RAM and disk; resource ceilings cannot be raised from app settings.
- R12: Compose deployment with pinned images, health checks, limits, log rotation, non-root services, internal network isolation, only the web service (and Prometheus, D6) on the shared proxy network.
- R13: CI on a self-hosted runner: frozen installs, lint, typecheck, Jest, pytest, integration tests, build, image build, `docker compose config`, dependency audit.
- R14: Internal-only health and metrics endpoints without high-cardinality labels or sensitive content; every component sends structured logs and errors to Sentry without personal data or content.
- R15: Documentation: README, AGENTS, PLAN, TODO, DEPLOY, `.env.example`, ADRs, upstream modifications and licenses.

## Non-goals

Temporal, YouTube upload/OAuth, Discord, automatic social publishing, Outline, public registration, multi-tenancy, billing, distributed processing, Kubernetes, Redis, RabbitMQ, a timeline editor, coding agents or MCP in the production runtime, cloud AI providers (extension point only), a second unrestricted Ollama.

## Proposed architecture

```text
Organizer ──(Cloudflare Zero Trust Access, Cf-Access-Jwt-Assertion)──> Cloudflare Tunnel on the shared network
                                                        │
                                       bastlirna-studio-web (Next.js 16)   ← on the shared network (+ prometheus, see D6)
                                         │   │    │
                      SQLite (volume) ───┘   │    └── /files/* → bastlirna-studio-upload (tusd, S3 store)
                                             │                         │
                                             │                         v
                                             │              bastlirna-studio-rustfs (internal only)
                                             │                         ^
                      SQLite ◄── bastlirna-studio-worker (Python 3.12) ┘
                                  ├─ local workspace volume (quota-checked)
                                  ├─ FFmpeg/FFprobe (libass), OpenCV + YuNet, faster-whisper
                                  ├─ Remotion + Chrome Headless Shell (bounded concurrency)
                                  └─ existing Ollama via OLLAMA_BASE_URL (no second instance)

Network `bastlirna-studio-internal` (internal: true for rustfs): web, worker, upload, rustfs, prometheus

bastlirna-studio-prometheus ── scrapes web /api/metrics and worker :9100 on the internal network
                            └─ alias `bastlirna-studio-prometheus` on the shared network, queried by the existing Grafana
```

Repository layout (adapted from the brief; agent-cut is inspiration only, see [docs/upstream.md](docs/upstream.md), so there is no `pipelines/` directory and no Rust):

```text
apps/web/                 Next.js app: UI, API routes, auth, SSE, range playback, tusd hooks
packages/contracts/       JSON Schemas (source of truth) + generated TS types and Python models
workers/media/            Python worker: jobs/, pipeline/ (own stage implementations), ai/, storage/, tests/
branding/                 Remotion templates and assets for Bastlírna (after Q6)
infra/docker/             Dockerfiles; infra/monitoring/; infra/runner/
docs/                     discovery, ADRs, architecture, upstream.md
docker-compose.yml, .env.example, DEPLOY.md, README.md
```

### State machine

Recording: `DRAFT → UPLOADING → QUEUED → PROCESSING → AWAITING_REVIEW → RENDERING → COMPLETED`, with `FAILED` and `CANCELLED` reachable from active states. Automatic mode skips `AWAITING_REVIEW` only when every validation gate passes; otherwise it lands there with a reason.

Stages (one row per recording × stage): `pending | running | succeeded | failed | cancelled | invalidated`, with attempt count, lease owner, lease expiry, heartbeat, timestamps, error, progress (only when measurable), input/output artifact references with checksums, pipeline version. A stage is succeeded only when its outputs are validated and recorded — never by file existence. Changing an input invalidates downstream stages explicitly.

| Studio stage | Upstream equivalent | Notes |
| --- | --- | --- |
| `ingest` | — | download originals from RustFS to workspace, checksum |
| `join` | 00 | |
| `probe` | 01 | + codec/container validation, profile check |
| `proxy` | 02 | libx264, bounded threads |
| `audio` | 03 | single-video: extract embedded audio |
| `sync` | 04 | skipped for single-video; screen optional; confidence recorded |
| `transcript` | 05 | faster-whisper, same JSON shape |
| `ai_editorial` | (Claude by hand upstream) | writes `edit_manual.json`, `highlights.json`, `teaser.json`, `youtube.json`, `social.json`, `article.json`, `subs_fixes.json` proposals |
| `edit_plan` | 06 plan | |
| `highlights` | 07 | |
| `previews` | 08 `--preview` | |
| `review` | 06 approve, 07 select | human gate (review mode) |
| `layout` | 10 | camera-only variant |
| `brand` | 11 | Bastlírna templates |
| `render` | — (new) | headless final MP4 + chapters |
| `reels` | 08 | |
| `check` | 09 | + final video validation |
| `metadata` | 12, 13 | outputs only, no publishing |
| `persist` | — | upload artifacts, cleanup workspace |

Optional artifact: FCPXML from 06 if it remains useful.

## Technical decisions and trade-offs

| Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- |
| D1 Upstream reuse | Vendor + patch; git submodule; reimplement | Own Python implementation, agent-cut as inspiration only; Rust `pk` dropped | Owner decision 2026-11-28 (Q1); SQLite + web UI replace `pk` |
| D2 Job queue | Temporal, Redis/BullMQ, SQLite | SQLite state machine, `BEGIN IMMEDIATE` claims, leases | Brief requirement; single host, single worker |
| D3 Uploads | Uppy XHR to Next.js; Uppy + tusd (S3 store); presigned multipart | **tus-js-client** (Uppy's tus engine, own branded UI) + **tusd** with S3 store to RustFS, pre-create/post-finish/pre-terminate hooks to web | Resumable, streams to object storage, no Node buffering, RustFS stays private |
| D4 Transcription | whisper.cpp, faster-whisper, OpenAI API | faster-whisper (CPU int8 default) | Brief; word timestamps; CTranslate2 respects thread limits |
| D5 Final render | Remotion for everything; FFmpeg concat/filtergraph | FFmpeg filtergraph from approved cut list; Remotion only for intro/outro/cards | Deterministic, streaming, bounded memory |
| D6 Metrics | Add Prometheus; Grafana SQLite plugin; push to existing Postgres | Dedicated `bastlirna-studio-prometheus` (pinned, 15-day and size-capped retention) scraping Studio only; the existing Grafana gets it as a datasource | Owner decision (Q7); no new Grafana. Adding the datasource changes another stack's Grafana and needs approval at that time |
| D7 Shared network | Name from the brief; name from existing deployments | External network named by `STUDIO_SHARED_NETWORK` (no default in this repository), never created or changed by Studio | Owner confirmed the name (Q9); kept out of the public repository |
| D8 CI runner | Dedicated runner container; host runner | Owner registers a host runner; repo uses `runs-on: [self-hosted, linux, x64]` like the maintainer's other repositories, memory-capped Buildx, concurrency group | Owner decision (Q5); RAM budget |
| D10 Authentication | next-auth with an IdP; Cloudflare Access only; both | Cloudflare Zero Trust Access in front; app verifies `Cf-Access-Jwt-Assertion` (team JWKS, `aud`) in `proxy.ts` and server code, plus an organizer email allowlist | Owner decision (Q3); local override of the central next-auth rule because Access already is the identity layer |
| D11 Deployment | Komodo; GitHub Actions + deploy script | Deploy server workflow of the private infrastructure repository on the self-hosted runner; images built on the host from the checkout (the GHCR workflow and deploy script here are unused) | Owner decision (Q4): no Komodo; owner confirmed the infrastructure repository as the release path (2026-12-08) |
| D12 Compute placement | GPU Whisper/NVENC; CPU | CPU by default (libx264, faster-whisper int8). The small shared GPU stays with Ollama | GPU path deferred |
| D13 Error reporting and logs | Logs only; self-built log shipping; Sentry | Sentry (errors and structured logs) for every component, plus JSON logs on stdout; agents-md privacy baseline | Owner request 2026-11-28; Prometheus stays for metrics (D6) |
| D9 Contracts | Zod-first; JSON Schema-first | Zod 4 in `packages/contracts` is the source of truth; `z.toJSONSchema` exports Draft 2020-12 schemas, datamodel-code-generator produces Pydantic v2 models; both committed and drift-checked | One generator instead of two; Zod is the central validation library. Cross-field rules (`end > start`, unique lists) are not expressible in JSON Schema and are re-checked in the Python validators (superseded JSON Schema-first on 2026-11-28) |

## Host and resource budget

Studio shares a single host with other applications. The host's hardware, Docker setup and the memory already reserved by other stacks are recorded in private infrastructure notes; they were checked on 2026-11-28 and leave room for the budget below, though with little headroom.

| Service | CPU | Memory | PIDs |
| --- | ---: | ---: | ---: |
| `bastlirna-studio-web` | 0.75 | 768 MiB | 256 |
| `bastlirna-studio-worker` | 2 (configurable up to 4) | 4 GiB | 512 |
| `bastlirna-studio-rustfs` | 0.75 | 1 GiB | 256 |
| `bastlirna-studio-upload` | 0.5 | 256 MiB | 128 |
| `bastlirna-studio-prometheus` | 0.25 | 384 MiB | 128 |
| **Total** | **4.25** | **~6.4 GiB** | |

Because headroom is small, the worker starts AI requests only after transcription finishes and never runs two heavy stages at once. RustFS data and the worker workspace share a filesystem with other Docker volumes, so admission thresholds count both; free space on it is still open (Q10). Studio never prunes or touches volumes of other stacks.

## Dependencies

New: Next.js 16, `jose` (Cloudflare Access JWT verification), next-intl, T3 Env, Tailwind 4, shadcn/Radix, Uppy, `better-sqlite3` (TASK-004: `node:sqlite` is still experimental in Node.js 24), tusd, RustFS (pinned tag), Prometheus (pinned tag), `prom-client`, Python 3.12, faster-whisper, OpenCV headless + YuNet (license to verify), NumPy/SciPy, Pydantic, `prometheus-client`, boto3, `sentry-sdk` (2.75.0) and `@sentry/nextjs`, FFmpeg (Debian, with libass), Remotion 4 (free license confirmed by owner, Q2), Chrome Headless Shell. Existing: Ollama (`qwen3.5:4b` present), GHCR, self-hosted runner, Cloudflare Tunnel on the shared network, the existing Grafana.

Environment variables (all server-side): `DATABASE_PATH`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `TUSD_HOOK_SECRET`, `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `ORGANIZER_EMAILS`, `METRICS_TOKEN`, `AI_PROVIDER`, `AI_MODEL`, `OLLAMA_BASE_URL`, resource ceilings (`WORKER_MAX_CONCURRENCY`, `FFMPEG_THREADS`, `WHISPER_THREADS`, `REMOTION_CONCURRENCY`, `MIN_FREE_DISK_GB`, `WORKSPACE_MAX_GB`, `MAX_UPLOAD_BYTES`, `MAX_RECORDING_SECONDS`, `STORAGE_HIGH_WATER_PERCENT`).

## Security considerations

- Cloudflare Zero Trust Access protects the hostname. The app still verifies the `Cf-Access-Jwt-Assertion` signature, issuer and `aud` on every request (a request reaching the container from the shared network without a valid token is rejected) and checks the email against `ORGANIZER_EMAILS`. CSRF: origin check on mutating routes.
- Prometheus has no authentication: on the shared network it is reachable by other containers. It holds only low-cardinality operational metrics; `/api/metrics` on web requires `METRICS_TOKEN`.
- tusd reachable only through the web app (`/files/*`, a streaming route handler outside `proxy.ts`, which would buffer bodies). The route verifies Access and adds a viewer assertion signed with `TUSD_HOOK_SECRET`; tusd forwards it to its hooks, which accept nothing without a valid, fresh signature. Any organizer may upload to any open recording (organizers share all recordings). Storage keys come from recording and upload IDs, never from file names.
- RustFS: dedicated credentials, private bucket, no anonymous policy, no host ports, not on the shared network.
- Playback/download through authenticated range-proxy routes; no public presigned URLs to internal hosts.
- Worker: argument-array subprocesses, timeouts, process-group kill, bounded output capture, sanitized file names, path containment checks for the workspace.
- AI: transcript passed as data inside delimited fields; the model returns sentence IDs; output validated; no tools.
- No Docker socket in any Studio container; non-root users; `no-new-privileges`; `read_only` where possible.
- Logs: recording/job IDs only, no transcript text, no credentials.

## Migration strategy

Greenfield. SQLite schema migrations are versioned and applied by the web container on start (forward-only, expand/contract). Rollback = revert on `main` and deploy again (images are built on the host, no older tags are kept), with a schema that is backward compatible for one release. Backups: SQLite online backup (`.backup`) + RustFS bucket mirror, documented in DEPLOY.md.

## Testing strategy

- Jest: contracts, state transitions, validation, auth guards, path handling.
- pytest: job claiming, leases, recovery, cancellation, timeouts, stage adapters, AI validation (deterministic fixtures), admission checks.
- Synthetic media fixtures generated by FFmpeg in tests (tone + test pattern, offset camera, drift, no-screen, single-video) — a few seconds each.
- Integration: Compose with RustFS + tusd + worker, mocked AI.
- Playwright E2E: create → upload → process → review → approve → MP4 → retrieve → restart → still completed.
- Opt-in real-model tests (`AI_INTEGRATION=1`) and opt-in real-media render tests, never in default CI.

## Acceptance criteria

- [ ] AC1 (R1, R2): Playwright creates a recording, uploads fixtures resumably (interrupt + resume), and the recording becomes `QUEUED` only after all required inputs validate.
- [ ] AC2 (R3): Objects exist only under `recordings/{id}/` in the Studio bucket; an anonymous S3 request is rejected; RustFS has no host port (`docker compose config`).
- [ ] AC3 (R4): pytest kills a worker mid-stage; after lease expiry a new worker resumes from that stage without redoing succeeded stages.
- [ ] AC4 (R5, R11): `docker inspect` shows CPU/memory/PID limits; worker refuses a job below `MIN_FREE_DISK_GB`.
- [ ] AC5 (R6): Invalid, out-of-range or fabricated AI outputs are rejected in tests and route the recording to review.
- [ ] AC6 (R7, R8): E2E approves cuts and produces an MP4 whose duration matches the cut list within one frame and whose A/V offset passes the lip-sync check.
- [ ] AC7 (R8): Headless render verified on at least one real representative recording (manual, approved budget).
- [ ] AC8 (R9, R10): SSE reconnect shows persisted state; video seeks via range requests; archive filters work.
- [ ] AC9 (R12–R14): CI passes all gates; health and metrics are not reachable from the shared network without auth.
- [ ] AC10 (R15): Docs distinguish implemented from planned functionality.

## Open questions

| ID | Question | Blocks | Owner |
| --- | --- | --- | --- |
| Q10 | Free space on the Docker host filesystem (private notes). | TASK-006 production thresholds | Maintainer |
| Q11 | Approve the remaining derived video branding (intro, outro, lower thirds, lecture camera+screen layout) on one sample; the manual has no video rules ([docs/brand.md](docs/brand.md#missing-from-the-manual)). Reel layout and subtitles approved 2026-11-28. | TASK-016 | Maintainer |

Resolved on 2026-11-28 by the owner: Q1 agent-cut as inspiration only, own Python, no Rust (D1). Q2 Remotion free license applies. Q3 Cloudflare Zero Trust Access (D10). Q4 no Komodo (D11). Q5 owner registers the runner; the repo is prepared like other repos (D8). Q7 add Prometheus (D6). Q8 host facts recorded in private notes. Q9 shared network name confirmed (D7). Q6 Bastlírna brand manual v9 read through the Zemiro MCP server with a new key; rules in [docs/brand.md](docs/brand.md).
