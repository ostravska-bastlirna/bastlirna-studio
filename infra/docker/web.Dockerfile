# syntax=docker/dockerfile:1.7
# Web app: Next.js standalone output with the workspace packages and better-sqlite3.
# Build from the repository root: docker build -f infra/docker/web.Dockerfile .
ARG NODE_IMAGE=node:24.22.1-trixie-slim@sha256:89c5244bc22a9bc3287d89ebc7e49b9cb5bb84cd40e6175ac3421d5a9f68b95a

FROM ${NODE_IMAGE} AS build
ENV NEXT_TELEMETRY_DISABLED=1 \
    SKIP_ENV_VALIDATION=1 \
    HUSKY=0
RUN corepack enable
WORKDIR /repo
COPY . .
RUN --mount=type=cache,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @studio/web... \
    && pnpm --filter @studio/web build

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3200 \
    DATABASE_PATH=/data/studio.sqlite
RUN groupadd --gid 10010 studio \
    && useradd --uid 10010 --gid studio --no-create-home --home-dir /nonexistent studio \
    && mkdir -p /data && chown studio:studio /data
WORKDIR /app
COPY --from=build --chown=studio:studio /repo/apps/web/.next/standalone ./
COPY --from=build --chown=studio:studio /repo/apps/web/.next/static ./apps/web/.next/static
USER studio
EXPOSE 3200
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3200/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
