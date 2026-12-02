# DEPLOY.md

Operational runbook for Bastlírna Studio. Agents run only commands written here. Host paths, network names and credentials are not in this repository; they live in the private infrastructure notes and reach the stack as environment variables.

## Environments

| Environment | Branch or ref | URL or host | Mechanism | Approval |
| --- | --- | --- | --- | --- |
| local | any | `http://localhost:3200` | `pnpm --filter @studio/web dev`, worker with `uv run`, RustFS and tusd from `compose.dev.yaml` | none |
| production | `main` (or a chosen commit) | behind Cloudflare Tunnel and Zero Trust Access | GitHub Actions `deploy.yml` (manual dispatch) on the self-hosted runner, images in GHCR, `deploy/deploy.sh` | explicit owner confirmation in the current session, plus the `production` environment reviewers |

## Required permissions

- GitHub: permission to run workflows in `ostravska-bastlirna/bastlirna-studio`; the `production` environment should have required reviewers.
- The workflow uses only the built-in `GITHUB_TOKEN` (push and pull GHCR images). No other secret is stored in GitHub.
- Host: the runtime env files, mode `0600`, managed by the operator outside Git (see private infrastructure notes).

## Verification gate

Must pass before any deployment:

```bash
pnpm check
```

`pnpm check` includes `pnpm compose:check`, which runs `scripts/check-compose-limits.sh` (pinned images, limits, hardening, health checks, network membership).

## Build

Built by `deploy.yml` with a memory-capped Buildx builder and pushed as `ghcr.io/ostravska-bastlirna/bastlirna-studio-{web,worker}:<commit SHA>`. Locally (needs the base images):

```bash
docker build -f infra/docker/web.Dockerfile -t bastlirna-studio-web:local .
docker build -f infra/docker/worker.Dockerfile -t bastlirna-studio-worker:local .
```

The worker build fails on purpose when FFmpeg is older than 7, has no libass, or IBM Plex Mono is missing.

## Services

| Service | Image | CPU | Memory | Networks | Notes |
| --- | --- | ---: | ---: | --- | --- |
| `web` | Studio web | 0.75 | 768 MiB | internal, shared (external) | applies database migrations on start; `/api/health` |
| `worker` | Studio worker | `WORKER_CPUS` (2) | 4 GiB | internal, egress | one job at a time; reaches host Ollama via `host.docker.internal` |
| `rustfs` | pinned digest | 0.75 | 1 GiB | internal | private bucket, no console |
| `upload` | tusd v2.10.1, pinned digest | 0.5 | 256 MiB | internal | reached only through the web app's `/files` |
| `whisper-models` | Studio worker | 1 | 1 GiB | egress | profile `setup`, one-shot model download |
| `prometheus` | v3.5.0, pinned digest | 0.25 | 384 MiB | internal, shared (external) | scrapes `web` `/api/metrics`; released only when configured (Monitoring) |

Every service is read-only with `tmpfs` for `/tmp`, drops all capabilities, has `no-new-privileges`, a PID limit, no swap and rotated JSON logs. Only `web` and `prometheus` join the shared network named by `STUDIO_SHARED_NETWORK`; Studio never creates or changes it (`external: true`). No service publishes a host port in production. The `egress` network exists because the worker must reach Ollama on the host; restrict its outbound traffic on the host firewall if needed.

Volumes: `bastlirna-studio-data` (SQLite, shared by web and worker, both UID 10010), `bastlirna-studio-workspace` (worker scratch, removed per recording), `bastlirna-studio-whisper-models`, `bastlirna-studio-rustfs-data`, `bastlirna-studio-rustfs-logs`, `bastlirna-studio-upload-tmp`, `bastlirna-studio-prometheus-data`.

## Environment variables

Interpolated into `docker-compose.yml` from the runtime env files:

| Variable | Used by | Notes |
| --- | --- | --- |
| `STUDIO_IMAGE_TAG` | web, worker | release commit SHA; written by `deploy/deploy.sh` into `STUDIO_RELEASE_ENV_FILE` |
| `STUDIO_SHARED_NETWORK` | web | existing external network of the tunnel |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION` | rustfs, upload, web, worker | RustFS credentials are its root credentials |
| `CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD` | web | Cloudflare Zero Trust Access application |
| `ORGANIZER_EMAILS` | web | comma-separated allowlist |
| `TUSD_HOOK_SECRET` | web | at least 32 random characters |
| `MAX_UPLOAD_BYTES` | web, upload | default 50 GiB |
| `AI_PROVIDER`, `AI_MODEL`, `OLLAMA_BASE_URL` | worker | default `ollama`, `qwen3.5:4b`, `http://host.docker.internal:11434` |
| `AI_THINK` | worker | default `false`; explicit `true` enables thinking for model comparison/workaround; see [AI troubleshooting](docs/ai-troubleshooting.md) |
| `WHISPER_MODEL` | worker, whisper-models | default `large-v3-turbo` |
| `WORKER_SENTRY_DSN` | worker | optional |
| `WEB_SENTRY_DSN` | web | optional; server-side errors and Sentry Logs of the web app |
| `RETENTION_INTERVAL_SECONDS`, `RETENTION_ABANDONED_UPLOAD_DAYS`, `RETENTION_FAILED_WORKSPACE_DAYS` | worker | optional; default 3600 s, 14 days, 14 days (see Retention) |
| `WORKER_CPUS`, `FFMPEG_THREADS`, `WHISPER_THREADS`, `MIN_FREE_DISK_GB`, `WORKSPACE_MAX_GB`, `MAX_RECORDING_SECONDS` | worker | resource ceilings with defaults |
| `STUDIO_METRICS_TOKEN` | web, prometheus | at least 32 random characters; bearer token for `/api/metrics`, unset disables the endpoint and Prometheus |
| `PROMETHEUS_GRAFANA_PASSWORD`, `PROMETHEUS_GRAFANA_PASSWORD_HASH` | prometheus | basic auth of user `grafana`; the hash is bcrypt (`htpasswd -nbBC 10 '' "$PASSWORD" \| tr -d ':\n'`), the plain value is used only by the health check |
| `PROMETHEUS_RETENTION_TIME`, `PROMETHEUS_RETENTION_SIZE` | prometheus | default `15d` (D6), `1GB` |
| `STUDIO_WEB_LOG_LEVEL` | web | `info` (default) or `debug` for per-request upload logs |
| `SCHEDULER_SERVICE_ID`, `SCHEDULER_TOKEN`, `SCHEDULER_LEASE_RESOURCE`, optional `SCHEDULER_URL`, `SCHEDULER_LEASE_TTL_SECONDS`, `SCHEDULER_NETWORK` | worker | only with `compose.scheduler.yaml`, see Host scheduler |

`deploy/deploy.sh` refuses to release when the Access settings, the organizer list, the hook secret or the shared network are missing. A new variable needs to exist in the runtime env file before the release that uses it.

Deploy workflow variables (GitHub repository or environment variables, not secrets): `STUDIO_DEPLOY_DIR`, `STUDIO_SOURCE`, `STUDIO_RELEASE_ENV_FILE`, optionally `STUDIO_COMPOSE_ARGS`. Optional for the web image build: `STUDIO_WEB_SENTRY_PUBLIC_DSN` (browser errors, baked into the bundle), `SENTRY_ORG` and `STUDIO_WEB_SENTRY_PROJECT` with the secret `SENTRY_AUTH_TOKEN` (source-map upload; passed as a BuildKit secret, never stored in the image). They point at the host Compose project that includes this repository's `docker-compose.yml`, the checkout it uses, and the file that holds `STUDIO_IMAGE_TAG`. That project must read `STUDIO_RELEASE_ENV_FILE` for interpolation (for example as a second `env_file` of its `include`), so a later redeploy of the whole host project keeps the released tag.

## Host scheduler

Optional. With `compose.scheduler.yaml` added to `STUDIO_COMPOSE_ARGS` (`-f docker-compose.yml -f compose.scheduler.yaml`), the worker takes an exclusive lease on a named resource from the host scheduler of watcher-agents (`apps/scheduler`, routes `/v1/services/<id>/leases/<resource>`) before each media stage, so a Studio stage never runs at the same time as another heavy job that uses the same resource, and those jobs wait for Studio.

- **Two sides, one credential.** The scheduler does not read the `SCHEDULER_*` variables below; it only knows identities from its own `SCHEDULER_IDENTITIES_JSON`. Studio's worker reads the variables and sends them. Both must carry the same values:

  | Scheduler (`SCHEDULER_IDENTITIES_JSON` entry) | Studio worker (runtime env) |
  | --- | --- |
  | `"id": "bastlirna-studio"` | `SCHEDULER_SERVICE_ID=bastlirna-studio` |
  | `"token": "<secret>"` | `SCHEDULER_TOKEN=<the same secret>` |
  | `"leaseResources": ["HEAVY_LOCAL_MODEL"]` | `SCHEDULER_LEASE_RESOURCE=HEAVY_LOCAL_MODEL` |

  For example `SCHEDULER_IDENTITIES_JSON=[{"id":"bastlirna-studio","token":"<secret>","leaseResources":["HEAVY_LOCAL_MODEL"]}]`, added to the existing array. The scheduler reads it only at start, so restart it after a change. Its owner sets this up; this repository never changes the scheduler.
- **Formats:** the service ID is lowercase letters, digits and hyphens starting with a letter (anything else is answered with 401 before the token is checked; the worker refuses to start with it). The token is 32–256 characters without whitespace; generate it with `openssl rand -hex 32` so it has no `$`, which Compose would expand in env files. The resource starts with a letter and uses letters, digits, `_`, `.` and `-`.
- **Answers:** 401 means the ID is unknown to the running scheduler or the token differs; 409 means the resource is not in that identity's `leaseResources`; 404 means the scheduler is older than the lease routes. The worker logs the status, never the token.
- **Network:** the scheduler's external Docker network (default `watcher-scheduler`, `SCHEDULER_NETWORK`). Studio joins it; it never creates or changes it.
- **Runtime env:** `SCHEDULER_SERVICE_ID`, `SCHEDULER_TOKEN` (secret), `SCHEDULER_LEASE_RESOURCE` (the same name the other jobs use), optionally `SCHEDULER_URL` (default `http://watcher-scheduler:4070`), `SCHEDULER_LEASE_TTL_SECONDS` (default 300, renewed every third) and `SCHEDULER_NETWORK`.
- **Behavior:** the worker asks only when a stage is waiting. Busy resource: the stage stays queued and the UI shows `scheduler_busy`; the worker log names the holder. Scheduler unreachable or refusing the credential: nothing starts (fail closed), the UI shows `scheduler_unavailable`. A lease the scheduler takes away mid-stage stops the stage and returns it to the queue without using an attempt. The lease is released after each stage, so other jobs can run between stages.
- **Disable:** remove the override from `STUDIO_COMPOSE_ARGS` and redeploy; without `SCHEDULER_URL` the worker ignores the scheduler.
- **Cooperative only:** the lease coordinates applications that ask for it; it does not limit processes that do not.

## Database migrations

- Location: `packages/db/migrations/*.sql` (embedded into the web build).
- Apply: automatically by the web app on start, before the worker starts (`worker` waits for a healthy `web`). The worker only checks `MIN_SCHEMA_VERSION`.
- Backward compatibility rule: expand, then contract. A migration must not break the previous worker release while the new web app is already running.

## First release on a host

Once, with the host Compose project prepared by the private infrastructure setup:

```bash
docker compose --project-directory "$STUDIO_DEPLOY_DIR" --profile setup run --rm whisper-models
```

Run it again only when `WHISPER_MODEL` changes. The worker itself has no internet access to download models.

## Release

### production

- **Command:** `gh workflow run deploy.yml --repo ostravska-bastlirna/bastlirna-studio --ref main -f ref=<commit SHA or main>`, then approve the `production` environment.
- **What it does:** builds and pushes both images for the commit, checks out the commit in `STUDIO_SOURCE`, writes `STUDIO_IMAGE_TAG`, pulls, starts RustFS, initialises the bucket (idempotent), starts `rustfs upload web worker` and waits until they are healthy. Other services of the host project are not touched.
- **Verify:** `docker compose --project-directory "$STUDIO_DEPLOY_DIR" ps rustfs upload web worker` shows all four `healthy` (upload: `running`), and the Studio URL loads after Cloudflare Access.
- **On failure:** the script prints service status, the last 80 log lines of web and worker, and the rollback command; then follow Rollback.
- **Never:** `docker compose down` or `--remove-orphans` on the host project (it may hold other applications); delete volumes; edit the shared network; run migrations by hand; push images or release without the owner's approval in the current session.

## Health checks

- web: `GET /api/health` inside the container returns `{"status":"ok"}` (the database is readable). It is not behind Access but reveals nothing else.
- worker: `python -m studio_worker.health` (database reachable at the required schema, FFmpeg present).
- rustfs: `GET /health`.

## Observability

- Errors and logs: Sentry for web (`WEB_SENTRY_DSN`, browser DSN at build time) and worker (`WORKER_SENTRY_DSN`), plus JSON logs in `docker compose logs`. Web log lines become Sentry Logs and `error` lines Sentry issues.
- Metrics: see Monitoring.

## Monitoring

`web` serves Prometheus text at `/api/metrics` with fixed-enum labels only (recording and stage status, stage name, upload role, worker state and pause reason); no IDs, file names or speaker names. Proxy.ts skips the path; the route requires `Authorization: Bearer $STUDIO_METRICS_TOKEN` and does not exist without it. The worker has no HTTP endpoint: its state, the queue and stored bytes are read from the shared database.

`prometheus` (config `infra/monitoring/prometheus.yml`) scrapes it every 30 s on the internal network and keeps data for `PROMETHEUS_RETENTION_TIME` or `PROMETHEUS_RETENTION_SIZE`, whichever is hit first. `deploy/deploy.sh` releases it only when `STUDIO_METRICS_TOKEN` and `PROMETHEUS_GRAFANA_PASSWORD_HASH` are set.

Grafana datasource (changes the Grafana stack, so done by the maintainer, not by this repository): type Prometheus, URL `http://bastlirna-studio-prometheus:9090`, basic auth user `grafana` with `PROMETHEUS_GRAFANA_PASSWORD`. Useful queries: `studio_recordings`, `studio_stages{status="failed"}`, `studio_worker_state`, `studio_oldest_queued_seconds`, `rate(studio_stage_succeeded_seconds_sum[1d]) / rate(studio_stage_succeeded_count[1d])`.

## Retention

The worker runs a retention pass right after start and then hourly while it has no stage to run (`workers/media/studio_worker/jobs/retention.py`). It:

- deletes objects of removed or replaced upload parts (with tusd's `.info` and `.part` files) an hour after removal, and aborts their open multipart uploads,
- deletes objects and multipart uploads under `originals/` that no upload row knows, once they are a day old,
- marks parts still `uploading` after `RETENTION_ABANDONED_UPLOAD_DAYS` as removed (only while the recording still takes uploads); the organizer uploads them again,
- removes local workspaces of completed, cancelled and unknown recordings, and of recordings failed for longer than `RETENTION_FAILED_WORKSPACE_DAYS`; such a recording's finished stages go back to pending, so a retry starts from the first stage.

Automatic retention never deletes originals of uploaded parts (also of failed or incomplete recordings), anything an artifact references, objects outside `originals/`, or recording metadata.

An organizer can explicitly delete a recording from the list, processing detail or upload page, including unfinished recordings. After confirmation, the web app atomically removes the recording and its jobs, upload rows, artifacts, highlights and events. A running worker loses its stage lease and stops on its next heartbeat. The browser also stops this tab's uploads. A durable `recording_deletions` request survives the database deletion: cleanup waits at least an hour and beyond the latest running stage lease, then removes the recording's entire S3 prefix (originals, intermediate files, previews and outputs), aborts multipart uploads and removes its workspace. Failed storage cleanup is retried on later retention passes; pending deletion prefixes are excluded from ordinary orphan cleanup. The worker needs schema version 5, applied by the web app before worker startup.

Each pass logs one `retention pass finished` line with counts.

## Backup and restore

What to back up: `bastlirna-studio-data` (SQLite: recordings, stages, uploads, artifact checksums) and `bastlirna-studio-rustfs-data` (originals and outputs). The workspace and model volumes can be recreated.

Backup (consistent SQLite copy while running, then the object data with the services stopped or from a filesystem snapshot):

```bash
docker compose --project-directory "$STUDIO_DEPLOY_DIR" exec worker python -c "import sqlite3; sqlite3.connect('/data/studio.sqlite').backup(sqlite3.connect('/data/backup.sqlite'))"
docker run --rm -v bastlirna-studio-data:/data:ro -v "$BACKUP_DIR":/backup busybox cp /data/backup.sqlite /backup/studio-$(date -u +%Y%m%dT%H%M%SZ).sqlite
docker run --rm -v bastlirna-studio-rustfs-data:/data:ro -v "$BACKUP_DIR":/backup busybox tar -C /data -czf /backup/rustfs-$(date -u +%Y%m%dT%H%M%SZ).tar.gz .
```

Restore: stop `web worker upload rustfs`, restore both volumes from the same point in time, start them again with `deploy/deploy.sh <SHA of that time>`. Restoring only the database leaves artifact rows pointing at missing objects; restoring only RustFS leaves unreferenced objects.

## Rollback

```bash
STUDIO_DEPLOY_DIR=... STUDIO_SOURCE=... STUDIO_RELEASE_ENV_FILE=... deploy/deploy.sh <previous SHA>
```

Previous releases are listed in `studio-releases.log` next to `STUDIO_RELEASE_ENV_FILE`; their images stay in GHCR. A rollback across a database migration is only safe while migrations follow expand, then contract; otherwise restore the database backup taken before the release.

## Impact by changed files

| Paths | Impact | Required step |
| --- | --- | --- |
| `apps/web/**`, `packages/**`, `pnpm-lock.yaml`, `infra/docker/web.Dockerfile` | web image | Release |
| `workers/media/**`, `infra/docker/worker.Dockerfile` | worker image | Release |
| `packages/db/migrations/**` | schema change | Release; check `MIN_SCHEMA_VERSION` and backward compatibility |
| `docker-compose.yml` | stack change | Release; new variables into the runtime env file first |
| `.github/workflows/deploy.yml`, `deploy/**` | release process | review with the owner |
| `docs/**`, `*.md`, tests only | none | none |

## Manual approval requirements

- Every production release, image push and runner change needs the owner's explicit confirmation in the current session.
- Automatic releases on push stay disabled until the owner approves them.
