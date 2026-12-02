#!/usr/bin/env bash
# Checks the production Compose file for the rules in DEPLOY.md: pinned images, CPU,
# memory and PID limits, log rotation, hardening, health checks and network membership.
# Usage: scripts/check-compose-limits.sh   (exit 1 with a list of problems)
set -euo pipefail
cd "$(dirname "$0")/.."

export S3_ACCESS_KEY_ID=placeholder S3_SECRET_ACCESS_KEY=placeholder S3_BUCKET=placeholder
export STUDIO_IMAGE_TAG=0123456789abcdef0123456789abcdef01234567
export STUDIO_SHARED_NETWORK=placeholder-shared STUDIO_METRICS_TOKEN=placeholder-metrics-token-placeholder-0

docker compose -f docker-compose.yml --profile setup config --format json | python3 -I -c '
import json, sys

config = json.load(sys.stdin)
problems = []
# tusd has no shell or HTTP client in its image; it is checked by the web app hooks.
NO_HEALTHCHECK = {"upload", "whisper-models"}
SHARED = {"web", "prometheus"}
for name, service in config["services"].items():
    image = service.get("image", "")
    def fail(message):
        problems.append(f"{name}: {message}")
    if "@sha256:" not in image and not image.startswith("ghcr.io/ostravska-bastlirna/bastlirna-studio-"):
        fail(f"image {image} is not pinned by digest")
    if image.startswith("ghcr.io/ostravska-bastlirna/") and not image.endswith(":0123456789abcdef0123456789abcdef01234567"):
        fail("Studio image is not tagged with STUDIO_IMAGE_TAG")
    for key in ("cpus", "mem_limit", "pids_limit"):
        if not service.get(key):
            fail(f"missing {key}")
    if service.get("memswap_limit") != service.get("mem_limit"):
        fail("memswap_limit must equal mem_limit (no swap)")
    logging = service.get("logging", {})
    if logging.get("driver") != "json-file" or "max-size" not in logging.get("options", {}):
        fail("log rotation missing")
    if not service.get("read_only"):
        fail("root filesystem is not read-only")
    if "ALL" not in service.get("cap_drop", []):
        fail("capabilities are not dropped")
    if "no-new-privileges:true" not in service.get("security_opt", []):
        fail("no-new-privileges missing")
    if str(service.get("user", "")).split(":")[0] in ("root", "0"):
        fail("runs as root")
    if name not in NO_HEALTHCHECK and not service.get("healthcheck"):
        fail("health check missing")
    if service.get("ports") :
        fail("publishes host ports (only the dev override may, on loopback)")
    # Compose cannot create secrets from the environment in a read-only container.
    if service.get("read_only") and service.get("secrets"):
        env_secrets = {k for k, v in config.get("secrets", {}).items() if "environment" in v}
        used = {item["source"] if isinstance(item, dict) else item for item in service["secrets"]}
        if used & env_secrets:
            fail("read-only service uses a secret from the environment (only file secrets work)")
    networks = set(service.get("networks", {}))
    if "shared" in networks and name not in SHARED:
        fail("joins the shared network")
shared = config["networks"].get("shared", {})
if not shared.get("external"):
    problems.append("networks.shared must be external (never created by Studio)")
if not config["networks"].get("internal", {}).get("internal"):
    problems.append("networks.internal must be internal")
if problems:
    print("\n".join(problems))
    sys.exit(1)
print("ok:", len(config["services"]), "services")
'
