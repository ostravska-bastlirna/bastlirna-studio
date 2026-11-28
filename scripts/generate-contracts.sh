#!/usr/bin/env bash
# Regenerates JSON Schemas and Python models from the Zod contracts in packages/contracts.
# Output is committed; CI runs `pnpm contracts:check` to make sure it is current.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/workers/media/studio_worker/contracts"

pnpm --dir "$ROOT" --filter @studio/contracts export

rm -rf "$OUT"
cd "$ROOT/workers/media"
uv run --frozen datamodel-codegen \
  --input "$ROOT/packages/contracts/schemas" \
  --input-file-type jsonschema \
  --output "$OUT" \
  --output-model-type pydantic_v2.BaseModel \
  --target-python-version 3.12 \
  --disable-timestamp \
  --use-standard-collections \
  --use-union-operator \
  --enum-field-as-literal all \
  --field-constraints \
  --use-annotated \
  --snake-case-field \
  --collapse-root-models \
  --formatters ruff-format
cp "$ROOT/packages/contracts/generated/state_machine.py" "$OUT/state_machine.py"
uv run --frozen ruff format --quiet "$OUT"
uv run --frozen ruff check --quiet --fix "$OUT"
