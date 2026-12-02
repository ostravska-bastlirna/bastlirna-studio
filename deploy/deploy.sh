#!/usr/bin/env bash
# Release Bastlírna Studio on the production host (run by .github/workflows/deploy.yml on
# the self-hosted runner, or by hand there). Rollback = run it again with an older SHA.
#
#   deploy/deploy.sh <40-character commit SHA>
#
# Environment (host paths come from the private infrastructure setup, never from Git):
#   STUDIO_DEPLOY_DIR        Compose project directory that includes this repository's
#                            docker-compose.yml (for example through an `include`).
#   STUDIO_SOURCE            Checkout of this repository used by that project.
#   STUDIO_RELEASE_ENV_FILE  File holding STUDIO_IMAGE_TAG, read by that project for
#                            interpolation; rewritten here with mode 0600.
#   STUDIO_COMPOSE_ARGS      Optional extra arguments for `docker compose` (e.g. --env-file).
#
# Only Studio services are touched; other applications in the same project are left alone
# (no --remove-orphans, no project-wide down).
set -euo pipefail

sha="${1:-}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "usage: $0 <40-character commit SHA>" >&2; exit 2; }
: "${STUDIO_DEPLOY_DIR:?set STUDIO_DEPLOY_DIR}"
: "${STUDIO_SOURCE:?set STUDIO_SOURCE}"
: "${STUDIO_RELEASE_ENV_FILE:?set STUDIO_RELEASE_ENV_FILE}"

read -r -a extra <<<"${STUDIO_COMPOSE_ARGS:-}"
compose=(docker compose --project-directory "$STUDIO_DEPLOY_DIR" "${extra[@]}")
services=(rustfs upload web worker)
releases="$(dirname "$STUDIO_RELEASE_ENV_FILE")/studio-releases.log"

previous=""
if [[ -f "$STUDIO_RELEASE_ENV_FILE" ]]; then
  previous="$(sed -n 's/^STUDIO_IMAGE_TAG=//p' "$STUDIO_RELEASE_ENV_FILE" | tail -n1)"
fi

echo "studio: checking out $sha"
if [[ -n "$(git -C "$STUDIO_SOURCE" status --porcelain)" ]]; then
  echo "studio: $STUDIO_SOURCE has local changes; refusing to deploy" >&2
  exit 1
fi
git -C "$STUDIO_SOURCE" fetch --quiet origin "$sha"
git -C "$STUDIO_SOURCE" checkout --quiet --detach "$sha"

echo "studio: recording release (previous: ${previous:-none})"
umask 077
temporary="$(mktemp "$STUDIO_RELEASE_ENV_FILE.XXXXXX")"
printf 'STUDIO_IMAGE_TAG=%s\n' "$sha" >"$temporary"
chmod 600 "$temporary"
mv -f "$temporary" "$STUDIO_RELEASE_ENV_FILE"
export STUDIO_IMAGE_TAG="$sha"

on_failure() {
  echo "studio: release $sha failed" >&2
  "${compose[@]}" ps --all "${services[@]}" >&2 || true
  "${compose[@]}" logs --no-color --tail 80 web worker >&2 || true
  if [[ -n "$previous" ]]; then
    echo "studio: roll back with: $0 $previous" >&2
  fi
}
trap on_failure ERR

echo "studio: validating configuration"
monitoring="$("${compose[@]}" config --format json | python3 -I -c '
import json, sys
config = json.load(sys.stdin)
services = config["services"]
missing = [
    f"web:{name}"
    for name in ("CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD", "ORGANIZER_EMAILS", "TUSD_HOOK_SECRET")
    if not (services.get("web", {}).get("environment") or {}).get(name)
]
shared = next((n for n in config["networks"].values() if n.get("external")), {})
if not shared or shared.get("name", "").endswith("-unset"):
    missing.append("STUDIO_SHARED_NETWORK")
for name in ("web", "worker"):
    if not services.get(name, {}).get("image", "").endswith(sys.argv[1]):
        missing.append(f"{name}: image is not tagged with the release SHA")
if missing:
    print("studio: missing settings: " + ", ".join(missing), file=sys.stderr)
    sys.exit(1)
# Prometheus is released only once its token and Grafana password hash are configured.
prometheus = (services.get("prometheus", {}).get("environment") or {})
token = (services.get("web", {}).get("environment") or {}).get("METRICS_TOKEN")
print("on" if token and prometheus.get("PROMETHEUS_GRAFANA_PASSWORD_HASH") else "off")
' "$sha")"
if [[ "$monitoring" == on ]]; then
  services+=(prometheus)
else
  echo "studio: Prometheus skipped (STUDIO_METRICS_TOKEN or PROMETHEUS_GRAFANA_PASSWORD_HASH not set)"
fi

echo "studio: pulling images"
"${compose[@]}" pull web worker

echo "studio: starting storage and preparing the bucket"
"${compose[@]}" up -d --wait --wait-timeout 180 rustfs
"${compose[@]}" run --rm --no-deps worker python -m studio_worker.storage.init

echo "studio: starting the application"
"${compose[@]}" up -d --wait --wait-timeout 300 "${services[@]}"

printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$sha" >>"$releases"
echo "studio: released $sha"
