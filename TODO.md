# TODO: Bastlírna Studio MVP

> Source plan: [PLAN.md](PLAN.md)
> Last synced with plan and code: 2026-12-02

Target: the MVP in PLAN.md. Pipeline stages are implemented in our own Python (agent-cut is inspiration only). The Bastlírna brand manual is available in docs/brand.md; video branding is derived and needs approval on one sample (Q11).

## Open decisions

| ID | Decision | Blocks |
| --- | --- | --- |
| Q10 | Free space on the Docker host filesystem (private notes) | TASK-006 production thresholds |
| Q11 | Approval of the remaining derived video branding (intro, outro, lower thirds, lecture layout); reels approved | TASK-016 |

## Tasks

### TASK-001: Discovery, PLAN.md and TODO.md exist

- **Status:** Completed
- **Plan:** [PLAN.md § Current implementation](PLAN.md#current-implementation)
- **Depends on:** none
- **Files:** `docs/discovery.md`, `AGENTS.md`, `PLAN.md`, `TODO.md`

Read-only discovery of agents-md, agent-cut, the existing deployment conventions and Zemiro.

**Acceptance criteria:**

- [x] Reuse, Linux, licensing, infrastructure and resource assessments are written with sources.
- [x] Blockers are recorded as open questions.

**Verification:**

```bash
agents-md todo-lint TODO.md
```

**Notes:**

**History:**

- 2026-11-28: Created and completed.

### TASK-002: Monorepo workspace builds and lints

- **Status:** Completed
- **Plan:** [PLAN.md § Proposed architecture](PLAN.md#proposed-architecture)
- **Depends on:** TASK-001
- **Files:** `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `tsconfig.base.json`, `.gitignore`, `.prettierrc.json`, `.prettierignore`, `.husky/`, `commitlint.config.cjs`, `eslint.config.mjs`, `packages/contracts/`, `workers/media/pyproject.toml`, `workers/media/uv.lock`, `workers/media/studio_worker/`, `workers/media/tests/`, `README.md`

pnpm@11.6.0 workspace (`apps/*`, `packages/*`), Python project with uv, Ruff, mypy, pytest; boilerplate from agents-md copied selectively.

**Acceptance criteria:**

- [x] `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm typecheck` pass on an empty app.
- [x] `uv run pytest`, `uv run ruff check`, `uv run mypy` pass in `workers/media`.

**Verification:**

```bash
pnpm install --frozen-lockfile && pnpm check
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Started.
- 2026-11-28: First `pnpm add` resolved TypeScript 7.0.2 (no JS API, breaks typescript-eslint and ts-jest) and ESLint 10 (incompatible with eslint-plugin-import); pinned TypeScript ~6.0 and dropped eslint-plugin-import.
- 2026-11-28: Completed. `pnpm install --frozen-lockfile && pnpm check` passed: ESLint, Prettier, tsc, Jest 3/3, Ruff, mypy strict, pytest 13/13.

### TASK-003: Shared contracts define recordings, stages, artifacts and editorial files

- **Status:** Completed
- **Plan:** [PLAN.md § State machine](PLAN.md#state-machine)
- **Depends on:** TASK-002
- **Files:** `packages/contracts/`, `scripts/generate-contracts.sh`, `workers/media/studio_worker/contracts/`, `workers/media/tests/test_contracts_parity.py`

Zod contracts for recording input, recording, stage, artifact, transcript, edit decisions and highlights, exported to JSON Schema and generated into Pydantic models (PLAN.md D9). Job events and the remaining editorial files (teaser, chapters, social, article, subtitle fixes) are added with the tasks that produce them (TASK-011, TASK-010).

**Acceptance criteria:**

- [x] TS and Python validate the same fixtures identically.
- [x] Generation is deterministic; `pnpm contracts:check` detects drift (wired into CI by TASK-020).

**Verification:**

```bash
pnpm contracts:check && pnpm check
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: `packages/contracts` skeleton with the recording status list exists (created with TASK-002); JSON Schema source of truth and generation still pending.
- 2026-11-28: Started. Switched from JSON Schema-first to Zod-first (PLAN.md D9).
- 2026-11-28: Completed. `pnpm check` passed (Jest 38/38, pytest 34/34, ESLint, Prettier, tsc, Ruff, mypy); two consecutive `pnpm contracts:generate` runs produced identical output.

### TASK-004: SQLite schema and job state machine with atomic claims

- **Status:** Completed
- **Plan:** [PLAN.md § State machine](PLAN.md#state-machine)
- **Depends on:** TASK-003
- **Files:** `packages/db/`, `packages/contracts/src/state-machine.ts`, `workers/media/studio_worker/jobs/`, `workers/media/studio_worker/contracts/state_machine.py`, `workers/media/tests/jobs/`

WAL, busy timeout, versioned migrations, recording and stage tables, transition guards, `BEGIN IMMEDIATE` claims, leases, heartbeats, cancellation flags, downstream invalidation.

**Acceptance criteria:**

- [x] Illegal transitions are rejected in both languages.
- [x] Two concurrent claimers never claim the same stage (test).
- [x] Expired lease is reclaimed; succeeded stages are not rerun.

**Verification:**

```bash
pnpm --filter @studio/db test && pnpm --filter @studio/contracts test && (cd workers/media && uv run pytest tests/jobs)
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Started. Chose better-sqlite3 over node:sqlite (experimental in Node.js 24).
- 2026-11-28: Completed. Shared state machine and stage plan in contracts (Python copy generated); migration 0001 with STRICT tables and CHECK constraints; TS repository (create, upload start, idempotent submit, cancel, retry of failed stages only, explicit invalidation); Python queue (claim, heartbeat, complete, fail with attempt budget, cancel, lease recovery). `pnpm check` passed: Jest 70/70, pytest 46/46 including a 4-process claim race and a TS→Python cross-language test.

### TASK-005: Dedicated RustFS and storage layer

- **Status:** Completed
- **Plan:** [PLAN.md § Security considerations](PLAN.md#security-considerations)
- **Depends on:** TASK-002
- **Files:** `docker-compose.yml`, `compose.dev.yaml`, `.env.example`, `packages/contracts/src/artifact.ts`, `workers/media/studio_worker/storage/`, `workers/media/tests/storage/`

Pinned RustFS image (tag + digest) as alias `bastlirna-studio-rustfs` on the internal network only, idempotent bucket init (`python -m studio_worker.storage.init`), private bucket, ID-based object keys shared with TypeScript (`objectKeyFor`), streaming upload/download with SHA-256 verification. The web-side storage client is added with uploads (TASK-013).

**Acceptance criteria:**

- [x] No host ports; not attached to the shared proxy network (`docker compose config`).
- [x] Anonymous access is denied (test).
- [x] Keys are only `recordings/{id}/…`; path traversal in names is impossible.

**Verification:**

```bash
pnpm compose:check && (cd workers/media && uv run pytest tests/storage)
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Started. Pinned rustfs/rustfs 1.0.5 (2026-11-10; 1.0.6 and 1.0.7 are younger than two weeks).
- 2026-11-28: First integration run failed: root-owned tmpfs prevented the non-root RustFS user from writing /data. Test tmpfs mounts now use uid/gid 10001; named volumes inherit that ownership from the image.
- 2026-11-28: Completed. pytest 70/70 including 7 tests against a hardened RustFS container (round trip, multipart, checksum mismatch, anonymous and wrong-credential denial, public policy removal). Compose smoke test: healthy, read-only, cap_drop ALL, 1 GiB, 0.75 CPU, 256 PIDs, log rotation, port only on 127.0.0.1 in the dev override, internal network, console not listening.

### TASK-006: Worker runtime with resource bounds, admission and recovery

- **Status:** Completed
- **Plan:** [PLAN.md § Requirements](PLAN.md#requirements)
- **Depends on:** TASK-004, TASK-005
- **Files:** `workers/media/studio_worker/runtime/`, `workers/media/studio_worker/__main__.py`, `workers/media/studio_worker/jobs/queue.py`, `workers/media/tests/runtime/`, `.env.example`

Single-concurrency loop, heartbeats, graceful SIGTERM, per-stage timeouts, process-group kill, bounded log capture, `nice`/`ionice`, thread env limits, disk/memory admission checks, workspace quota and cleanup. Stages are pluggable; the production registry is empty until TASK-008, so unimplemented stages fail with `stage_not_implemented` instead of succeeding. Tests use fake stages.

**Acceptance criteria:**

- [x] Cancel kills the whole process tree (test).
- [x] Below `MIN_FREE_DISK_GB` jobs stay queued (test).
- [x] Restart mid-stage resumes from that stage (test).

**Verification:**

```bash
cd workers/media && uv run pytest tests/runtime
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Started.
- 2026-11-28: Completed. Process groups with SIGTERM/SIGKILL escalation, allowlisted child environment, size-capped logs, nice/ionice, heartbeat thread with its own connection, admission probes (disk, workspace, memory incl. cgroup headroom, load), graceful release without using an attempt, workspace cleanup on COMPLETED/CANCELLED. pytest 102/102 including tree kill, leader-exit cleanup, timeout, bounded output, admission, organizer cancel, graceful shutdown and a SIGKILL crash resumed by a second worker. Production thresholds still depend on Q10.

### TASK-007: Synthetic media fixtures cover all input profiles

- **Status:** Completed
- **Plan:** [PLAN.md § Testing strategy](PLAN.md#testing-strategy)
- **Depends on:** TASK-002
- **Files:** `workers/media/tests/media_fixtures.py`, `workers/media/tests/conftest.py`, `workers/media/tests/test_media_fixtures.py`

FFmpeg-generated few-second fixtures: camera with offset and drift, separate mic, screen, no screen, single video with embedded audio, split files.

**Acceptance criteria:**

- [x] Fixtures are generated in tests, not committed as binaries above 1 MB.
- [x] Ground truth (camera offset 1.5 s, 1000 ppm drift, screen offset 0.8 s, slide changes every 4 s) is verified by measurement, not assumed.

**Verification:**

```bash
cd workers/media && uv run pytest tests/test_media_fixtures.py
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Started.
- 2026-11-28: The drift check failed with the first fixture (200 ppm gives only 2.4 ms over 12 s); drift exaggerated to 1000 ppm so short fixtures show it clearly.
- 2026-11-28: Completed. Session-scoped FFmpeg fixtures (~8 s): 24-bit microphone WAV and split parts, camera MP4 with offset, drift and split parts, silent screen MKV with timed slides, single video with embedded audio, corrupt file. 8 tests verify streams, durations, splits, offset (within one frame), drift (within 1 ms), slide timing and corrupt-file rejection. Nothing binary is committed.

### TASK-008: Linux stages join → transcript run on fixtures

- **Status:** Completed
- **Plan:** [PLAN.md § State machine](PLAN.md#state-machine)
- **Depends on:** TASK-006, TASK-007
- **Files:** `workers/media/studio_worker/pipeline/`, `workers/media/studio_worker/storage/store.py`, `workers/media/tests/pipeline/`, `workers/media/tests/media_fixtures.py`

libx264 instead of VideoToolbox, faster-whisper with the upstream transcript shape, sync with recorded confidence, camera-only and single-video branches.

**Acceptance criteria:**

- [x] All three profiles reach `transcript` on fixtures.
- [x] Recovered offsets match fixture offsets within one frame.

**Verification:**

```bash
cd workers/media && uv run pytest tests/pipeline -m "not slow"
RUN_WHISPER_TESTS=1 uv run pytest tests/pipeline -m slow   # opt-in, downloads the tiny model
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md, blocked on Q1.
- 2026-11-28: Unblocked: Q1 resolved, own Python implementation inspired by agent-cut.
- 2026-11-28: Started. faster-whisper 1.2.1 with ctranslate2 4.9.0 and huggingface-hub 2.4.0 (newer releases younger than two weeks).
- 2026-11-28: First run: window correlation scores ~0.1 because drift smears the peak; switched the window criterion to peak clarity and added a second pass that resamples each window by the first drift estimate. Loudness reached only -16.3 LUFS (linear loudnorm capped by true peak); added gain plus a -2 dBFS limiter before linear loudnorm.
- 2026-11-28: Completed. Stages ingest, join, probe, proxy, audio, sync, transcript registered. On fixtures: camera offset 1.5005 s (truth 1.5), drift 1001.5 ppm (truth 1000), screen offset within one frame, clean audio residual <= 1 ms, about -14 LUFS. Silent screens get confidence `none`. Limitations: no visual sync yet, split screen recordings joined without gaps, real Whisper only in an opt-in test (not run yet), nothing verified on Linux yet.
- 2026-11-28: Opt-in real Whisper test run (model `tiny`, 75 MB download approved by the owner). First run failed: faster-whisper 1.2.1 passes `metadata_errors` to PyAV, which av 19 no longer accepts. Fixed by decoding audio with FFmpeg to 16 kHz float32 and passing the samples to the model, so PyAV is not used for decoding. Test passes. Manual check on Czech speech synthesized by macOS: 16 words, understandable but with errors typical for `tiny`; `large-v3-turbo` quality and speed on the server are still to be measured.

### TASK-009: Headless final render produces a valid MP4

- **Status:** In progress
- **Plan:** [PLAN.md § Technical decisions and trade-offs](PLAN.md#technical-decisions-and-trade-offs)
- **Depends on:** TASK-008
- **Files:** `workers/media/studio_worker/pipeline/render.py`, `workers/media/studio_worker/pipeline/timeline.py`, `workers/media/tests/pipeline/test_render.py`

FFmpeg filtergraph from approved cuts, offsets and drift, camera/screen or camera-only layout, intro/outro/teaser, final chapters, stream and duration validation. Optional FCPXML artifact.

**Acceptance criteria:**

- [x] Fixture render duration matches the cut list within one frame; lip-sync check passes.
- [ ] Verified on one real recording with an approved budget (AC7).

**Verification:**

```bash
cd workers/media && uv run pytest tests/pipeline/test_render.py
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md, blocked on Q1.
- 2026-11-28: Unblocked: Q1 resolved.
- 2026-11-28: Started. Segment-wise H.264 render with identical encoder settings joined without re-encoding, single-pass audio from the clean main audio, optional intro/outro normalized to 1080p30, chapters mapped to final-video time and embedded, output validation (codecs, 1920x1080, 30 fps, AAC 48 kHz, durations, chapters). Sources with sync confidence `none` are refused unless confirmed in `sync_overrides.json`.
- 2026-11-28: Test with flash/beep markers and an exaggerated 1 % drift found a one-frame shift per segment: `setpts=PTS-STARTPTS` after an accurate seek moved frames earlier. Fixed; markers now land within 7 ms of their audio (frame grid). The camera+screen layout is derived from the brand manual and awaits Q11. Real-recording verification (AC7) not done yet; FCPXML export not implemented.

### TASK-010: Reels, check and metadata stages

- **Status:** Completed
- **Plan:** [PLAN.md § State machine](PLAN.md#state-machine)
- **Depends on:** TASK-008
- **Files:** `workers/media/studio_worker/pipeline/editorial.py`, `workers/media/studio_worker/pipeline/captions.py`, `workers/media/studio_worker/pipeline/reels.py`, `workers/media/studio_worker/pipeline/check.py`, `workers/media/studio_worker/pipeline/metadata.py`, `packages/contracts/src/chapters.ts`, `workers/media/tests/pipeline/test_reels_and_metadata.py`

**Acceptance criteria:**

- [x] Selected highlights produce 1080×1920 reels with subtitles; check report passes on fixtures.
- [x] YouTube-compatible chapters use final-video times.

**Verification:**

```bash
cd workers/media && uv run pytest tests/pipeline/test_reels_and_metadata.py
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md, blocked on Q1.
- 2026-11-28: Unblocked: Q1 resolved.
- 2026-11-28: Note: the local macOS FFmpeg (Homebrew) has no `ass` filter; burned-in subtitles need FFmpeg with libass (worker image, CI).
- 2026-11-28: Completed. Stages highlights (contract plus sentence-ID checks that reject invented times, snapped to sentence boundaries, configurable 30-60 s), previews (all candidates, 540x960), reels (selected, 1080x1920, camera aligned like the render, screen below when synchronized, speaker bar, subtitles as Pillow PNGs overlaid by FFmpeg, so no libass), check (format, duration, two-line safe-width subtitles, reel audio within 1 ms of the main audio, camera within one frame), metadata (SRT/VTT on the final-video timeline, plain transcript, chapters with YouTube rule checks). New `chapters` contract. A visual check moved subtitles from the slide area to the camera/screen seam. Not done here: face-tracked crop (center crop for now), social copy and article (need AI output, TASK-011), layout approval (Q11).
- 2026-11-28: Reel layout and subtitle styling approved by the maintainer on the sample frame.

### TASK-011: AI editorial adapter with Ollama and strict validation

- **Status:** Completed
- **Plan:** [PLAN.md § Requirements](PLAN.md#requirements)
- **Depends on:** TASK-003
- **Files:** `workers/media/studio_worker/ai/`, `workers/media/studio_worker/pipeline/edit_plan.py`, `workers/media/studio_worker/pipeline/gate.py`, `workers/media/studio_worker/jobs/queue.py`, `packages/contracts/src/youtube.ts`, `workers/media/tests/ai/`

Provider interface, Ollama implementation (JSON schema `format`), semantic chunking, per-chunk candidates, merge and global ranking, sentence-ID references, bounded retries, prompt/model/params recorded. Integration with stages waits for TASK-008.

**Acceptance criteria:**

- [x] Automatic mode passes the review gate only when validation and sync confidence pass; until then `_advance_recording` stops every recording at review.

- [x] Python validators re-check cross-field rules the generated models cannot express (`end > start`, `lastWord >= firstWord`, unique lists).

- [x] Invalid JSON, out-of-range times, invalid IDs, overlaps, duration violations and fabricated quotes are rejected (tests with fixtures).
- [x] Prompt-injection text in a transcript does not change the output schema or trigger actions (test).

**Verification:**

```bash
cd workers/media && uv run pytest tests/ai
RUN_OLLAMA_TESTS=1 AI_PROVIDER=ollama OLLAMA_BASE_URL=... uv run pytest tests/ai -m slow   # opt-in
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Added criterion for cross-field checks missing from generated Pydantic models.
- 2026-11-28: Added the automatic-mode review gate criterion (left open by TASK-004).
- 2026-11-28: Completed. Provider interface with an Ollama client over plain HTTP (`/api/chat`, JSON Schema `format`, `think: false`, no tools); Pydantic response models are both the schema sent to the model and the validator; transcript chunked by sentences, per-chunk analysis plus one final ranking call; candidates referencing unknown IDs, outside 30-60 s, with banned brand terms or with quotes that were not said are dropped; malformed JSON retried with feedback (bounded); unusable output sets `review_required` instead of failing. New `youtube` contract. Minimal `edit_plan` (pause shortening merged with AI cuts). Automatic mode: conservative AI trims and pause cuts approved, top clips selected, review skipped only when AI and sync gates pass (otherwise `status_reason` explains why). Quality of qwen3.5:4b on Czech talks not evaluated (TASK-024); teaser, social copy, article and transcript corrections not implemented (TASK-025).

### TASK-012: Web app shell with Cloudflare Access authentication and authorization

- **Status:** Completed
- **Plan:** [PLAN.md § Security considerations](PLAN.md#security-considerations)
- **Depends on:** TASK-002
- **Files:** `apps/web/`, `packages/db/src/progress.ts`, `packages/db/src/migrations.generated.ts`

Next.js 16, next-intl (`cs`), T3 Env, Tailwind 4 with brand tokens from docs/brand.md, shadcn, `proxy.ts` verifying `Cf-Access-Jwt-Assertion` (jose, team JWKS, `aud`) and the organizer allowlist on all routes.

**Acceptance criteria:**

- [x] Sentry follows the complete agents-md Next.js boilerplate (client, Node.js, Edge, `onRequestError`, sanitizer, `sentryLogger`, `apiErrorResponse`, source maps) with Sentry Logs enabled; no replay or tracing (TASK-022).

- [x] Requests without a valid Access JWT, with a wrong `aud`, or from a non-allowlisted email get 401/403 (test).

**Verification:**

```bash
pnpm --filter web test && pnpm --filter web build
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Unblocked: Q3 resolved as Cloudflare Zero Trust Access; next-auth replaced by Access JWT verification.
- 2026-11-28: Added the Sentry boilerplate criterion (TASK-022).
- 2026-11-29: Started. Next.js 16.4.6 app with brand tokens (Tailwind 4), self-hosted IBM Plex Mono, next-intl (cs), T3 Env, Cloudflare Access JWT verification in proxy.ts and in every page/route (dev bypass refused in production), migrations embedded for bundling. Processing screen approved by the owner as the visual direction, without the background grid. Open: Sentry boilerplate criterion, remaining screens.
- 2026-12-02: Completed. agents-md Sentry boilerplate (client, Node.js, Edge, `onRequestError`, sanitizer, `sentryLogger`, `apiErrorResponse`, source maps behind `SENTRY_AUTH_TOKEN`) with Sentry Logs, no replay or tracing; tests for the sanitizer, response contract and log forwarding. Remaining screens are TASK-015.

### TASK-013: Recording creation and resumable upload via tusd

- **Status:** In progress
- **Plan:** [PLAN.md § Technical decisions and trade-offs](PLAN.md#technical-decisions-and-trade-offs)
- **Depends on:** TASK-004, TASK-005, TASK-012
- **Files:** `apps/web/`, `packages/contracts/src/upload.ts`, `packages/db/src/uploads.ts`, `packages/db/migrations/0002_uploads.sql`, `workers/media/studio_worker/pipeline/inputs.py`, `docker-compose.yml`, `compose.dev.yaml`

**Acceptance criteria:**

- [ ] Interrupted upload resumes; duplicate submission is idempotent; recording becomes `QUEUED` only after validation (E2E).

**Verification:**

```bash
pnpm --filter @studio/web test:e2e
```

**Notes:**

- Upload parts live in `uploads` (migration 0002); the worker's ingest turns finished parts into `original_*` artifacts with a SHA-256 on first download and checks their size (`MIN_SCHEMA_VERSION` 2).
- Validation before `QUEUED`: allowed role per profile, extension per role, size limit, container recognised from the first bytes (post-finish hook, ranged GET), every part finished and numbered without gaps.
- Removed parts keep their stored object until retention (TASK-017) deletes unreferenced originals.
- New web settings (server-only): `TUSD_URL`, `TUSD_HOOK_SECRET`, `MAX_UPLOAD_BYTES`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION`, `PIPELINE_VERSION`.

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-29: Started. tusd pinned to v2.10.1 (v2.10.2 to v2.10.4 are younger than two weeks). `proxy.ts` buffers request bodies up to 10 MB and truncates the rest, so `/files` is a streaming route handler outside the proxy matcher. Unit tests for contracts, DB, hooks, signature and worker adoption pass; the real tusd + RustFS E2E is pending.

### TASK-014: Processing view with SSE, logs, retry and cancel

- **Status:** In progress
- **Plan:** [PLAN.md § Requirements](PLAN.md#requirements)
- **Depends on:** TASK-006, TASK-012
- **Files:** `apps/web/`

**Acceptance criteria:**

- [ ] SSE reconnect restores state from the database; no fabricated percentages (E2E).

**Verification:**

```bash
pnpm --filter web test:e2e -- processing
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-29: Processing view with SSE (Last-Event-ID resume, bounded stream lifetime, keepalive), circuit-trace pipeline, block progress bars only for measured progress, scanning bar otherwise, live log. Retry and cancel actions and an E2E reconnect test are still missing.
- 2026-11-30: Retry (failed stages only), cancel (confirmed on the page) and review approval added as server actions; events that arrive with a server refresh are merged into the live log. The E2E reconnect test is still missing.

### TASK-015: Review, detail, archive, dashboard and settings screens

- **Status:** In progress
- **Plan:** [PLAN.md § Requirements](PLAN.md#requirements)
- **Depends on:** TASK-013, TASK-014
- **Files:** `apps/web/`

**Acceptance criteria:**

- [ ] Range playback seeks; approvals persist; archive filters work; settings cannot exceed server ceilings (tests).

**Verification:**

```bash
pnpm --filter web test && pnpm --filter web test:e2e
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-30: Started. Review approval (`approveReview`, mirrors the worker's `approve_review`), outputs list with downloads and in-page lecture playback through a range-passing artifact route. Review editing (cuts, highlights, sync confirmation), archive filters and settings are still missing.
- 2026-12-01: Reel selection in review. Reviewed recordings used to finish with zero reels: the AI preselected clips only in automatic mode and review could not select any. Now the AI preselects its best `REELS_COUNT` in both modes; the `previews` stage stores candidates in the new `highlights` table (migration 0004, worker `MIN_SCHEMA_VERSION` 4); review lists them with their previews and lets organizers toggle them (`setHighlightSelected`); approval is refused when reels are requested and none is selected; `reels` renders the stored selection and fails with `no_reels_selected` on an empty one; `highlights` fails with `no_highlights` when nothing survived validation. Not checked in a browser (another session's dev server held the folder); covered by db, component and worker tests. Adjusting clip times in review is still missing.

### TASK-016: Bastlírna branding for UI and video templates

- **Status:** In progress
- **Plan:** [PLAN.md § Open questions](PLAN.md#open-questions)
- **Depends on:** TASK-012
- **Files:** `branding/`, `apps/web/src/app/globals.css`, `docs/brand.md`

**Acceptance criteria:**

- [ ] Every brand value cites the docs/brand.md section it comes from.
- [ ] One sample of intro, lower third and reel subtitles is approved by the organizer before the rest is built (Q11).

**Verification:**

```bash
grep -rniE 'shadow|gradient|rounded-(sm|md|lg|xl|full)' apps/web/src branding || true
```

**Notes:**

- `layout` (composition in `layout.json`, checks synchronization before render) and `brand` (intro, outro, lower third with Pillow + FFmpeg) are registered; render draws from them. A test keeps every planned stage registered.
- The look is Derived (Q11): needs approval on a rendered sample with the real IBM Plex Mono before broad use.

**History:**

- 2026-11-29: Started. Layout and brand stages implemented and tested; render validation now checks a constant 30 fps by frame count (the average rate drifted when the last frame was cut short, which failed renders without cuts).
- 2026-11-28: Created from PLAN.md, blocked on Q2 and Q6.
- 2026-11-28: Q2 resolved; still blocked on Q6 (no working Zemiro key yet).
- 2026-11-28: Unblocked: brand manual v9 read with a new Zemiro key and extracted to docs/brand.md.

### TASK-017: Retention and storage management

- **Status:** Completed
- **Plan:** [PLAN.md § Requirements](PLAN.md#requirements)
- **Depends on:** TASK-005, TASK-006
- **Files:** `workers/media/studio_worker/jobs/retention.py`, `workers/media/studio_worker/runtime/worker.py`, `workers/media/studio_worker/runtime/settings.py`, `workers/media/tests/jobs/test_retention.py`, `DEPLOY.md`

**Acceptance criteria:**

- [x] Originals of failed/incomplete jobs and final artifacts are never auto-deleted; metadata survives cleanup (tests).
- [x] Objects of removed or replaced upload parts (`uploads.status = 'removed'`) and abandoned tus uploads (`.info`, `.part`, open multipart uploads) are cleaned up.

**Verification:**

```bash
cd workers/media && uv run pytest tests/jobs/test_retention.py
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-12-02: Completed. The worker runs a pass at start and hourly while idle: removed/replaced parts (with `.info`, `.part`, open multipart uploads) after 1 h, unknown objects under `originals/` after 24 h, parts stuck `uploading` for 14 days marked removed (recording still open), workspaces of completed/cancelled/unknown recordings, and of recordings failed for 14 days (finished stages back to pending, so a retry starts over). Tested with an in-memory bucket; not yet run against RustFS (Docker unavailable locally).

### TASK-018: End-to-end test from creation to restart-stable completion

- **Status:** In progress
- **Plan:** [PLAN.md § Testing strategy](PLAN.md#testing-strategy)
- **Depends on:** TASK-009, TASK-010, TASK-011, TASK-015
- **Files:** `workers/media/tests/e2e/test_full_flow.py`, `packages/db/scripts/e2e-driver.ts`, `package.json`

**Acceptance criteria:**

- [ ] The 10-step E2E scenario from the brief passes with mocked AI.

**Verification:**

```bash
pnpm test:e2e:full
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Unblocked: Q1 resolved; depends on regular tasks only.
- 2026-12-02: Started. `pnpm test:e2e:full` runs create → upload (pre-create, stored object, post-finish check) → submit twice → process → review gate → restarted worker waits → approve → render (duration = kept cut list + intro/outro, within two frames) → outputs listed and stored → restart → still completed, through the real packages/db functions and worker stages with a scripted LLM. Open: the browser (Playwright) and the tus interrupt/resume step against tusd.

### TASK-019: Production Compose, networking, deploy script and DEPLOY.md

- **Status:** In progress
- **Plan:** [PLAN.md § Proposed architecture](PLAN.md#proposed-architecture)
- **Depends on:** TASK-005, TASK-006, TASK-012
- **Files:** `docker-compose.yml`, `infra/docker/`, `DEPLOY.md`, `.env.example`, `deploy/deploy.sh`, `.github/workflows/deploy.yml`

**Acceptance criteria:**

- [x] The worker image installs `fonts-ibm-plex` (reel subtitles fail without it; Pillow's fallback font has no Czech diacritics).

- [ ] The worker image ships FFmpeg 7 or newer with libass (render uses `-/filter_complex`).

- [ ] Whisper models are provisioned without internet access from the worker (baked into the image or a one-shot download into a models volume); `WHISPER_OFFLINE=1` in production.

- [ ] Pinned images, limits, PID limits, health checks, log rotation, non-root, only web and prometheus on the external network (`docker compose config` + inspect script).
- [x] Only web and prometheus join the external network named by `STUDIO_SHARED_NETWORK`; Studio never creates or modifies it.
- [ ] Deploy workflow follows the maintainer's existing conventions (release files copied locally on the runner host, runtime env files mode 0600 outside Git) and runs only on manual dispatch until approved.
- [x] Backup, restore and rollback documented.

**Verification:**

```bash
docker compose config --quiet && scripts/check-compose-limits.sh
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Unblocked: no Komodo (Q4), shared network name confirmed (Q9), Cloudflare Access (Q3). Deployment follows existing conventions: GitHub Actions + GHCR + deploy script.
- 2026-11-28: Added Whisper model provisioning (worker network is internal-only).
- 2026-11-28: Added the FFmpeg 7+ requirement from the render stage.
- 2026-11-28: Added the IBM Plex Mono font requirement from the reels stage.
- 2026-11-30: Started. Web (Next.js standalone, non-root, `/api/health`) and worker images (Debian 13: FFmpeg 7.1 with libass and `fonts-ibm-plex` asserted at build time; non-root; `studio_worker.health`), Compose services `web`, `worker` and one-shot `whisper-models` (profile `setup`, offline worker afterwards), `scripts/check-compose-limits.sh` in `pnpm compose:check`, `deploy/deploy.sh` (touches only Studio services, writes the release tag, rollback by SHA), manual `deploy.yml` and DEPLOY.md with backup, restore and rollback. Standalone web server smoke-tested locally (migrations, health, 401 without Access). Not yet verified: building the images (base images not pulled locally), a release on the host, the host project reading `STUDIO_RELEASE_ENV_FILE`.
- 2026-12-02: Added the `prometheus` service (TASK-021) and web Sentry settings (build args, BuildKit secret for source maps, `WEB_SENTRY_DSN`); `deploy/deploy.sh` releases Prometheus only when configured. `pnpm compose:check` passes. Images still not built locally (Docker daemon unreachable), no release on the host.

### TASK-020: CI workflow ready for the owner-registered self-hosted runner

- **Status:** Pending
- **Plan:** [PLAN.md § Technical decisions and trade-offs](PLAN.md#technical-decisions-and-trade-offs)
- **Depends on:** TASK-002
- **Files:** `.github/workflows/ci.yml`

**Acceptance criteria:**

- [ ] CI installs FFmpeg/FFprobe (with libass) so media fixture tests run instead of skipping.

- [ ] Jobs use `runs-on: [self-hosted, linux, x64]` and the same PATH pinning and Buildx memory cap as the maintainer's other repositories.
- [ ] Runner registration steps are documented for the owner in DEPLOY.md; no registration is performed by the agent.
- [ ] All gates from R13; no secrets exposed to pull requests from forks; concurrency group prevents parallel heavy builds.

**Verification:**

```bash
actionlint .github/workflows/ci.yml
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Unblocked: owner registers the runner himself (Q5); repo is prepared like the maintainer's other repositories.
- 2026-11-28: Added FFmpeg requirement for media fixture tests (TASK-007).

### TASK-021: Health endpoints, metrics and dedicated Prometheus

- **Status:** In progress
- **Plan:** [PLAN.md § Technical decisions and trade-offs](PLAN.md#technical-decisions-and-trade-offs)
- **Depends on:** TASK-004, TASK-012
- **Files:** `apps/web/src/app/api/health/`, `apps/web/src/app/api/metrics/`, `infra/monitoring/prometheus.yml`, `docker-compose.yml`

Liveness, readiness and low-cardinality metrics in Prometheus text format. A pinned `bastlirna-studio-prometheus` scrapes web and worker on the internal network, with retention capped by time and size, and is reachable by the existing Grafana on the shared proxy network as `bastlirna-studio-prometheus`. Adding the Grafana datasource changes another stack and is only documented here.

**Acceptance criteria:**

- [x] Metrics contain no recording IDs, filenames or speaker names (test).
- [ ] `promtool check config` passes; Prometheus has CPU and memory limits and `--storage.tsdb.retention.size`.

**Verification:**

```bash
pnpm --filter web test -- metrics
```

**Notes:**

**History:**

- 2026-11-28: Created from PLAN.md.
- 2026-11-28: Scope extended with dedicated Prometheus (Q7).
- 2026-12-02: Started. `/api/metrics` (bearer `METRICS_TOKEN`, 404 without it, skipped by proxy.ts) renders fixed-enum metrics from `collectMetrics` in packages/db: recordings and stages by status, stage wall time, uploads and stored bytes, oldest queued age, worker state and pause reasons. Compose `prometheus` v3.5.0 (pinned digest, 0.25 CPU, 384 MiB, 15 d / 1 GB retention, basic auth for Grafana). Open: `promtool check config` (needs Docker) and the Grafana datasource (another stack, documented in DEPLOY.md).

### TASK-022: Every component sends structured logs and errors to Sentry

- **Status:** Completed
- **Plan:** [PLAN.md § Technical decisions and trade-offs](PLAN.md#technical-decisions-and-trade-offs)
- **Depends on:** TASK-006
- **Files:** `workers/media/studio_worker/observability.py`, `workers/media/studio_worker/runtime/worker.py`, `workers/media/studio_worker/__main__.py`, `workers/media/studio_worker/storage/init.py`, `workers/media/tests/test_observability.py`, `.env.example`

Sentry following the agents-md baseline (`boilerplate/sentry`): no PII, no tracing or replay, sanitized events, operational metadata only. Python processes log JSON to stdout and, when `SENTRY_DSN` is set, send Sentry structured logs (INFO+) and issues (ERROR, uncaught exceptions). The web app adopts the complete Next.js boilerplate in TASK-012.

**Acceptance criteria:**

- [x] Worker and storage init log JSON with `recording_id`, `stage`, `attempt`, `code` fields and never log content.
- [x] Sentry is disabled without `SENTRY_DSN`; with it, INFO+ records become Sentry logs and ERROR records issues.
- [x] Events contain no user, request, extra, breadcrumbs or stack-frame variables; secret env values are redacted in events, logs and stdout (tests with an in-memory transport).
- [x] A permanent stage failure is one Sentry issue tagged with stage and recording, fingerprinted by stage and error code.
- [x] The web app sends errors and logs through the boilerplate `sentryLogger` (TASK-012).

**Verification:**

```bash
cd workers/media && uv run pytest tests/test_observability.py
```

**Notes:**

**History:**

- 2026-11-28: Created on request ("Sentry everywhere with logs"). Worker part implemented with sentry-sdk 2.75.0 (newest release older than two weeks); `data_collection` replaces the deprecated `send_default_pii`. Web part waits for TASK-012.
- 2026-12-02: Web part done with @sentry/nextjs 11.13.0: `lib/log.ts` lines become Sentry Logs and `error` lines issues through `sentryLogger`; JSON API errors go through `apiErrorResponse`. Not yet seen in a real Sentry project.

### TASK-023: Persist stage uploads outputs to RustFS and registers artifacts

- **Status:** Completed
- **Plan:** [PLAN.md § State machine](PLAN.md#state-machine)
- **Depends on:** TASK-005, TASK-010
- **Files:** `workers/media/studio_worker/pipeline/persist.py`, `workers/media/studio_worker/pipeline/publish.py`, `workers/media/studio_worker/ids.py`, `workers/media/tests/pipeline/test_persist.py`

Upload validated outputs (lecture MP4, reels, subtitles, transcript, metadata, chosen intermediates) to `recordings/{id}/outputs/...` with checksums, record them in `artifacts`, then let the worker remove the workspace. Until this exists, outputs stay in the worker workspace only.

**Acceptance criteria:**

- [x] Every output is uploaded with SHA-256 and has an `artifacts` row; re-running replaces rows idempotently.
- [x] A failed upload fails the stage without deleting the workspace.

**Verification:**

```bash
cd workers/media && uv run pytest tests/pipeline -k persist
```

**Notes:**

**History:**

- 2026-11-28: Created; found while finishing TASK-010 (no task owned the `persist` stage).
- 2026-11-28: Completed. Shared `publish()` uploads with checksum verification and upserts the `artifacts` row by object key; previews and the transcript are published by their own stages so review can use them before any final render; `persist` publishes the lecture, reels, subtitles, transcript and metadata. pytest covers the full pipeline to COMPLETED with every object verified in storage, idempotent republishing and a failing upload (retryable, no row, workspace kept).

### TASK-024: Editorial quality of the AI model is measured on real Czech talks

- **Status:** Blocked
- **Plan:** [PLAN.md § Technical decisions and trade-offs](PLAN.md#technical-decisions-and-trade-offs)
- **Depends on:** TASK-011
- **Files:** `docs/`
- **Blocker:** Needs real recordings and the server Ollama; owner provides recordings and an approved test budget.

Run the editorial flow with `qwen3.5:4b` (and, for comparison, `qwen3:8b`) on representative talks; record acceptance rate of cuts, clips and chapters, latency and memory. Decide whether the default model is good enough.

**Acceptance criteria:**

- [ ] A short written evaluation with numbers per model and a recommendation.

**Verification:**

```bash
RUN_OLLAMA_TESTS=1 uv run pytest tests/ai -m slow
```

**Notes:**

**History:**

- 2026-11-28: Created from TASK-011 (the brief forbids assuming quality without testing).

### TASK-025: Teaser, social copy, article and transcript corrections are suggested

- **Status:** Pending
- **Plan:** [PLAN.md § Requirements](PLAN.md#requirements)
- **Depends on:** TASK-011
- **Files:** `workers/media/studio_worker/ai/`, `packages/contracts/src/`

Remaining AI tasks from the brief: teaser sentences (cold open), social posts in the brand voice, article or structured summary, suggested transcript corrections (vocabulary-based). Each with a contract, validation against the transcript and review.

**Acceptance criteria:**

- [ ] Each output has a contract, cross-checks against the transcript and tests with a scripted provider.

**Verification:**

```bash
cd workers/media && uv run pytest tests/ai
```

**Notes:**

**History:**

- 2026-11-28: Created from the parts of TASK-011 not done yet.

## Deferred

- Face tracking (YuNet) for the camera crop in reels and the screen layout; center crop until then.

- Optional FCPXML export of the approved edit for manual finishing in DaVinci Resolve.

- Visual sync for silent screen recordings (slide changes seen by the camera); until then such screens get confidence `none` and need review.
- Placing paused screen-recording parts on the timeline (gaps) instead of joining them back to back.

- Scoped RustFS access keys for web and worker instead of the instance root key (the instance is dedicated to Studio; hardening follow-up before production).

- Anthropic/OpenAI-compatible providers (interface only).
- Optional GPU path for faster-whisper and NVENC after a GPU-sharing decision (Q8).
