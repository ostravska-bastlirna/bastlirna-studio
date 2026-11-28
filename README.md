# Bastlírna Studio

Internal postproduction tool for Ostravská Bastlírna meetup recordings: upload camera, microphone and screen recordings, process them on a self-hosted worker, review AI suggestions and render the final lecture video, reels, subtitles and metadata.

> Status: early development. Only the workspace tooling exists. Nothing below "Planned" is implemented yet.

## Implemented

- pnpm workspace (`pnpm@11.6.0`, Node.js 22+) with strict TypeScript 6.0, ESLint 10, Prettier, Jest, Husky and commitlint.
- `packages/contracts`: recording status contract (first shared type).
- `workers/media`: Python 3.12 project managed by uv with Ruff, mypy (strict) and pytest; workspace path containment helper.

## Planned

Web app, uploads, RustFS storage, job queue, media pipeline, AI suggestions, review, rendering, deployment and monitoring. See [PLAN.md](PLAN.md) and [TODO.md](TODO.md).

## Local development

Requirements: Node.js 22+, pnpm (the pinned version is selected automatically), uv, Python 3.12.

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
