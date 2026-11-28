# Discovery and feasibility (Phase 0)

> Date: 2026-11-28
> Scope: read-only inspection of reference repositories and resources. No code was copied from upstream.

Every statement below is either backed by a file that was opened (path given) or explicitly labeled **Assumption** or **Unverified**.

## Sources inspected

| Source | Revision | How |
| --- | --- | --- |
| `TurniXXD/agents-md` | `main` @ `e1b27ff` (fetched 2026-11-28) | Read only |
| `pehapkari/agent-cut` | `main` @ `dcabc72` | Shallow clone in a scratch directory, read only |
| Existing self-hosted deployments | — | Private repositories, read only. Findings with host or network details are kept in private infrastructure notes |
| Zemiro MCP | Bastlírna Ostrava brand manual v9 | MCP tools, read only |

Host hardware, Docker setup, networks and the existing services were confirmed by the maintainer on 2026-11-28. Those details are intentionally not in this public repository.

## 1. Central conventions (agents-md)

Applicable defaults from `AGENTS.md` and `docs/agent/*.md`:

- Next.js 16 App Router with `proxy.ts`, Node.js 22+, `pnpm@11.6.0`, strict TypeScript, Server Components by default.
- Tailwind CSS v4 semantic tokens, shadcn-style components on Radix, Lucide icons.
- React Hook Form + Zod, **next-auth**, **next-intl** (Czech `cs` default, all UI text translated), **T3 Env**.
- Jest for unit tests, Playwright for E2E and visual tests; tests in the nearest `__tests__` folder.
- Dedicated API layer; no `fetch` in React components; business logic out of UI.
- A separate backend only when Next.js cannot cover a requirement — the reason must be stated first (here: long-running CPU-bound media processing in Python).
- Planning via `skills/planning` with `PLAN.md` + `TODO.md` (`### TASK-NNN:` format, `agents-md todo-lint`).
- `DEPLOY.md` from `templates/DEPLOY.md`; agents only run commands written there.
- Boilerplate: `boilerplate/dockerfiles/{nextjs,python-be}.Dockerfile`, `boilerplate/.github/workflows/ci.yml`, `boilerplate/eslint.config.mjs`, Husky + commitlint.
- Internal authenticated apps may define their own cookie/storage policy (documented in `AGENTS.md`).

Conflicts with the project brief:

| Topic | Central rule | Brief | Proposed resolution |
| --- | --- | --- | --- |
| Authentication | next-auth when auth is part of the product | "Use existing auth infrastructure" | Resolved (PLAN.md D10): Cloudflare Zero Trust Access in front; the app verifies the Access JWT and an organizer allowlist instead of next-auth. |
| Python unit tests | Jest | Python worker tests | Jest for TypeScript; pytest for the Python worker (local override in `AGENTS.md`). |
| Monitoring | — | Prometheus metrics | See §3: no Prometheus exists. |

## 2. agent-cut reuse assessment

### Licensing — BLOCKER

- No `LICENSE`/`COPYING` file in the repository; GitHub API reports `license: null`.
- `pipeline/remotion/package.json` declares `"license": "UNLICENSED"`.
- Without an explicit license, default copyright applies: copying, modifying or redistributing the code requires the author's permission. This is not legal advice; it is the reason the brief's "verify the upstream license" condition fails.
- Third-party parts with their own terms:
  - Montserrat (`tools/fonts/OFL.txt`) — SIL OFL 1.1, reusable.
  - Hagrid font — commercial (trial only), pehapkari-specific, **not to be used**.
  - YuNet model (opencv_zoo) — downloaded by `run.sh`; license to be verified per model card. **Unverified.**
  - Remotion 4.0.536 — README states free for individuals, non-profits and companies up to 3 people, otherwise a company license. Whether Ostravská Bastlírna qualifies is **unverified** (Q2).

**Resolved 2026-11-28:** the owner decided agent-cut is inspiration only; Studio has its own Python implementation and no Rust (see [upstream.md](upstream.md)). The reuse matrix below therefore reads as "what to learn from each stage", not "what to copy". Remotion's free license applies (owner confirmation, Q2).

Original consequence: until permission exists, nothing from `agent-cut` is vendored into this repository. Work that does not need upstream code (contracts, queue, worker shell, storage, web app, infrastructure) can proceed.

### What the pipeline is

Fifteen short Python scripts (`pipeline/00_join.py` … `14_index.py`; with `run.sh` and the main Remotion sources ~4 700 lines, plus ~1 700 lines of Rust in `pk/`), a `run.sh` dispatcher, a Remotion project for graphics, JSON schemas, and a Rust TUI/CLI `pk` for managing events and speakers in a filesystem layout. State is purely file-based (`work/`, `out/` per lecture directory); `pk status` derives stage state from file mtimes.

Editorial inputs (`edit_manual.json`, `teaser.json`, `highlights.json`, `subs_fixes.json`, `youtube.json`, `social.json`, `article.json`) are **written by a human or by Claude in an interactive session** (`06_edit.py`, `07_highlights.py`, `12_youtube.py`, `13_publish.py` docstrings). The pipeline itself makes no LLM calls.

### Reuse matrix (if permission is granted)

| Stage | Reuse | Adaptation needed |
| --- | --- | --- |
| 00 join | Direct | `h264_videotoolbox` (line 104) → encoder selection |
| 01 probe | Direct | — |
| 02 proxy | Direct | `h264_videotoolbox` (line 23) → encoder selection |
| 03 audio | Direct | — |
| 04 sync | Direct for camera+mic+screen | Requires screen proxy (`change_signal(... screen.mp4)`); profile 3 and "no screen" need new branches |
| 05 transcript | Format reused | `mlx_whisper` → faster-whisper, same JSON shape (`segments[].words[] {w,s,e,p}`) |
| 06 edit | Plan/approve logic + `edit_manual.json` format | Hard dependency on `src("screen")` in `fcpxml()`; FCPXML stays optional |
| 07 highlights | Direct (validation 30–60 s, snapping to words) | Input written by AI adapter instead of Claude |
| 08 reels | Mostly direct (libx264, ASS subtitles, YuNet cameraman) | Branding, font, accent colors |
| 09 check | Direct | Font path |
| 10 layout | Direct | Requires screen; branding |
| 11 brand | Structure reusable | All visuals are pehapkari-specific (elephant, purple palette, Hagrid) → new Bastlírna templates |
| 12 youtube | `timeline()` mapping reused | — |
| 13 publish | Partially | HTML outputs are for a local Apache vhost; Studio renders its own views |
| 14 index | Not reused | Replaced by the Studio web UI |
| `pk` (Rust) | Not reused | Replaced by SQLite + web UI; schemas reused as contract reference |

### What must be built from scratch

- **Headless final render.** Upstream ends at `out/lecture.fcpxml` for DaVinci Resolve. A deterministic FFmpeg render of approved cuts + teaser + intro + program layout + outro does not exist. Critical feasibility milestone.
- **Single-video profile** (embedded audio) and **camera+mic without screen** — `lecture.schema.json` requires `audio` and `camera`; steps 04/06/10 assume a screen.
- **AI editorial adapter** producing the editorial JSON files from the transcript (Ollama, chunked, validated).
- **Job state, retries, cancellation, resource bounding** — upstream has none (mtimes only, `subprocess.run` without timeouts, unbounded ffmpeg threads).

### Linux migration findings

| Item | Location | Linux replacement |
| --- | --- | --- |
| `h264_videotoolbox` | `00_join.py:104`, `02_proxy.py:23` | `libx264` default with bounded `-threads`; NVENC/VAAPI only when detected and configured |
| `mlx-whisper` | `05_transcript.py`, `common.py:79` | `faster-whisper` (CTranslate2), CPU int8 default; CUDA only if the container has GPU access |
| Homebrew, `uv` via brew, arm64 static ffmpeg download | `run.sh:30-41` | Debian ffmpeg (has libass) in the worker image; no runtime downloads |
| Hagrid font + Avenir Next fallback | `11_brand.py:40`, README | Brand-manual fonts (unknown, see §4) with an OFL fallback |
| Remotion headless Chrome downloaded on first render | README | Pre-installed Chrome Headless Shell in the image; `--concurrency` bounded |
| Local Apache vhost for previews | `CLAUDE.md` | Studio preview API with range requests |

Upstream timings on M1 Pro for a 45-minute talk (README): proxy ~7 min, audio ~4 min, sync ~1.5 min, Whisper large-v3 ~15–20 min, layout render ~10–15 min. **No Linux numbers exist yet.** CPU-only Whisper large-v3 within a 2-CPU budget is expected to be several times slower (**assumption**, to be measured with an approved budget).

## 3. Infrastructure compatibility

Summary of the private findings, without host or network specifics:

- Deployment follows the maintainer's existing conventions: GitHub Actions on a self-hosted runner on the production host, images in GHCR tagged by commit SHA, a local deploy script, runtime environment files outside Git with mode `0600`.
- Applications reach the internet through Cloudflare Tunnel on an external shared Docker network and are protected with Cloudflare Zero Trust Access. Host ports bind to loopback only.
- Another application already runs a shared RustFS instance. Studio runs its own dedicated RustFS on a private network and never joins or reuses the shared one.
- An existing Grafana is available; there is no Prometheus, so Studio adds a small dedicated Prometheus (PLAN.md D6).
- An existing Ollama instance serves `qwen3.5:4b`. Studio uses it through `OLLAMA_BASE_URL` and does not deploy a second instance. The host GPU is small and shared with Ollama, so Studio defaults to CPU processing.
- The host is shared with memory-limited stacks of other applications, so every Studio service has an explicit CPU, memory and PID limit (PLAN.md § Host and resource budget). Komodo is not used.

## 4. Brand manual

The Zemiro brand manual for "Bastlírna Ostrava" (version 9) was read on 2026-11-28 after the maintainer provided an access key for that project. Rules and how Studio applies them are in [brand.md](brand.md). The manual has no video-specific rules; video branding is derived and needs approval on one sample (PLAN.md Q11).

## 5. Technical risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| No upstream license | Phase 1 cannot reuse code | Ask author for a license (MIT/Apache-2.0); otherwise reimplement from documented file formats only |
| Headless render quality/sync | Core deliverable | Early spike on real media; validate duration, A/V offset (lip-sync check like `09_check.py`) |
| CPU Whisper speed | Hours per talk under 2 CPUs | faster-whisper int8, model choice per setting; optional GPU only with approved budget |
| GPU contention with the shared Ollama | Ollama latency for other stacks | Sequence AI after transcription; one AI request at a time; no second Ollama |
| Qwen 3.5 4B editorial quality in Czech | Unusable suggestions | Sentence-ID referencing, strict validation, review mode default; evaluate on real talks |
| Disk: originals + proxies + renders on the same disk as RustFS | Host disk exhaustion | Admission checks, workspace quota, high-water mark, retention |
| Builds via host Docker socket escape runner limits | CI starves media worker | Buildx memory cap, no build during processing (concurrency group) |
| Remotion license eligibility | Legal | Confirm (Q2) before production use |

## 6. What requires approval

See the Open questions table in [PLAN.md](../PLAN.md#open-questions).
