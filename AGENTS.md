# Bastlírna Studio

Follows the [central template](https://github.com/TurniXXD/agents-md/blob/main/AGENTS.md). Only local additions and overrides are listed here.

Internal media postproduction tool for Ostravská Bastlírna meetup recordings. Not a public site, not a general video editor. Current state and decisions: [PLAN.md](PLAN.md), tasks: [TODO.md](TODO.md), discovery findings: [docs/discovery.md](docs/discovery.md).

## Local overrides

- **Separate backend is justified:** long-running, CPU-bound media processing runs in a Python 3.12 worker (`workers/media`). The Next.js app never runs FFmpeg, Whisper or Remotion itself.
- **Python tests use pytest** (Jest stays for TypeScript). Python is formatted and linted with Ruff and type-checked with mypy in strict mode.
- **Persistence is SQLite** (WAL, busy timeout) on a local volume shared by web and worker. No Redis, RabbitMQ, Temporal or separate database container.
- **Internal authenticated app:** session cookies are allowed without a consent banner. No analytics.
- **Authentication overrides next-auth:** Cloudflare Zero Trust Access is the identity layer. The app verifies `Cf-Access-Jwt-Assertion` (JWKS, issuer, `aud`) and an organizer email allowlist on every request. Joining a Docker network is never treated as authentication.
- **Deployment:** through the **Deploy server** workflow of the private infrastructure repository, which builds the images on the host from a checkout of this repository's `main`. This repository's `deploy.yml` and `deploy/deploy.sh` are not used. No Komodo.
- **Monitoring:** a dedicated Prometheus for Studio, queried by the existing Grafana. No other monitoring stack.

## Hard boundaries

- `pehapkari/agent-cut` is inspiration only: never copy, vendor or link its code, templates or schema files. The Rust `pk` tool is out of scope. See `docs/upstream.md`.
- Brand rules come from [docs/brand.md](docs/brand.md) (Zemiro brand manual "Bastlírna Ostrava"). Do not invent rules; anything not in the manual is marked **Derived** and needs organizer approval. IBM Plex Mono only, radius 0, no shadows, gradients or green.
- Do not use pehapkari branding (elephant, purple palette, Hagrid font).
- Subprocesses go through `StageContext.run` / `run_command`: argument arrays, own process group, timeout, cancellation, bounded output and an allowlisted environment; never a shell string and never `subprocess` directly in stage code.
- Log through the standard `logging` module with `extra={...}` fields (`recording_id`, `stage`, `attempt`, `code`, …); `observability.py` turns them into JSON lines and Sentry logs. Never log transcripts, file contents, user input or credentials. The web app uses the agents-md `sentryLogger`.
- A stage is registered only when it really works; unregistered stages must keep failing with `stage_not_implemented`.
- Transcripts and AI output are untrusted data. The AI provider gets no tools, shell, credentials or filesystem access.
- Storage paths use recording IDs, never user-supplied file names.
- Never touch other stacks on the shared host: the shared proxy network, other applications' storage, their containers, Cloudflare, DNS or VPN.
- Host, network and credential details are not part of this repository. They are kept in private infrastructure notes and reach the app only through environment variables.
- No production deployment, runner registration, image push or heavy test on the shared server without explicit approval in the current session.

## Commands

| Purpose | Command |
| --- | --- |
| Install | `pnpm install --frozen-lockfile` and `cd workers/media && uv sync --frozen` |
| All gates | `pnpm check` |
| TypeScript | `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test` |
| Python worker | `pnpm worker:lint`, `pnpm worker:test` |
| Compose | `pnpm compose:check` validates `docker-compose.yml` and `compose.dev.yaml` |
| Web | `pnpm --filter @studio/web dev` (port 3200; `apps/web/.env.local` with `DATABASE_PATH`, `ORGANIZER_EMAILS`, `STUDIO_DEV_USER_EMAIL`) |
| Design preview | `DATABASE_PATH=../../data/demo.sqlite pnpm --filter @studio/web demo:seed`, then `demo:simulate` for live progress (refuses non-demo databases and production) |
| Migrations | edit `packages/db/migrations/*.sql`, then `pnpm --filter @studio/db generate` (embedded copy for bundlers; a test checks they match) |
| Worker | `cd workers/media && uv run python -m studio_worker` (settings from `.env`, see `.env.example`) |
| Local storage | `docker compose -f docker-compose.yml -f compose.dev.yaml up -d --wait rustfs` (needs `.env` from `.env.example`) |
| Local uploads | `docker compose -f docker-compose.yml -f compose.dev.yaml up -d --wait rustfs upload`; the web app then needs `TUSD_URL=http://127.0.0.1:18080`, `TUSD_HOOK_SECRET` and the `S3_*` settings |
| Upload E2E | `pnpm --filter @studio/web test:e2e` against a running web app with uploads configured (skips otherwise) |
| Contracts | `pnpm contracts:generate` after changing `packages/contracts/src`; `pnpm contracts:check` fails on stale output |
| Images | `docker build -f infra/docker/{web,worker}.Dockerfile .` (production builds them on the host, see [DEPLOY.md](DEPLOY.md)) |
| Release | only as written in [DEPLOY.md](DEPLOY.md), after the owner's confirmation |

Contracts: edit only the Zod sources in `packages/contracts/src`. `packages/contracts/schemas`, `packages/contracts/fixtures`, `packages/contracts/generated` and `workers/media/studio_worker/contracts` are generated — never edit them by hand.

Tooling notes:

- TypeScript is pinned to 6.0: TypeScript 7 (native) has no JS API yet, which typescript-eslint and ts-jest require.
- ESLint 10 without `eslint-plugin-import` (not compatible with ESLint 10); only deep relative imports (`../../*`) are restricted.
- Markdown is excluded from Prettier to keep documentation tables stable.
- SQLite access: `better-sqlite3` in `packages/db` (owns migrations in `packages/db/migrations`, applied by the web app), Python `sqlite3` in `workers/media/studio_worker/jobs` (checks `MIN_SCHEMA_VERSION`, never migrates). Every queue mutation uses `BEGIN IMMEDIATE`. A new migration bumps `MIN_SCHEMA_VERSION` only when the worker needs it.
- Web UI: approved style lives in `apps/web/src/app/globals.css` tokens and `components/ui`; reuse them. Step animations only, `prefers-reduced-motion` respected, no background grid (owner decision), meaning never by color alone (text tags like `[ok]`, `[ček]`). Time-dependent text renders only in the browser to avoid hydration mismatches.
- Python integration tests that call pnpm or Docker are marked `integration` and skip when the tool is missing. RustFS tests start a throwaway container with the image pinned in `docker-compose.yml`.
