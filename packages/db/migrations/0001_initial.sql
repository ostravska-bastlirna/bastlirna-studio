-- Initial schema. Times are UTC ISO 8601 strings with milliseconds and a `Z` suffix
-- (e.g. 2026-11-28T17:00:00.000Z) so that string comparison equals time comparison.
-- Status values mirror packages/contracts; keep the CHECK lists in sync with
-- RECORDING_STATUSES and STAGE_STATUSES when they change (a migration test enforces it).

CREATE TABLE recordings (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26),
  status         TEXT NOT NULL CHECK (status IN (
                   'DRAFT', 'UPLOADING', 'QUEUED', 'PROCESSING', 'AWAITING_REVIEW',
                   'RENDERING', 'COMPLETED', 'FAILED', 'CANCELLED')),
  status_reason  TEXT,
  profile        TEXT NOT NULL CHECK (profile IN ('camera_mic', 'camera_mic_screen', 'single_video')),
  mode           TEXT NOT NULL CHECK (mode IN ('review', 'automatic')),
  input_json     TEXT NOT NULL CHECK (json_valid(input_json)),
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  -- Incremented on every write; callers use it for optimistic concurrency.
  revision       INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE INDEX recordings_status_idx ON recordings (status, updated_at);

CREATE TABLE stages (
  id                TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26),
  recording_id      TEXT NOT NULL REFERENCES recordings (id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  ordinal           INTEGER NOT NULL,
  status            TEXT NOT NULL CHECK (status IN (
                      'pending', 'running', 'succeeded', 'failed', 'cancelled', 'invalidated')),
  attempt           INTEGER NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  max_attempts      INTEGER NOT NULL CHECK (max_attempts >= 1),
  lease_owner       TEXT,
  lease_expires_at  TEXT,
  heartbeat_at      TEXT,
  started_at        TEXT,
  finished_at       TEXT,
  cancel_requested  INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1)),
  progress_json     TEXT CHECK (progress_json IS NULL OR json_valid(progress_json)),
  error_json        TEXT CHECK (error_json IS NULL OR json_valid(error_json)),
  pipeline_version  TEXT NOT NULL,
  UNIQUE (recording_id, name),
  UNIQUE (recording_id, ordinal),
  -- A running stage always has a lease.
  CHECK (status <> 'running' OR (lease_owner IS NOT NULL AND lease_expires_at IS NOT NULL))
) STRICT;

CREATE INDEX stages_claim_idx ON stages (status, recording_id, ordinal);
CREATE INDEX stages_lease_idx ON stages (lease_expires_at) WHERE status = 'running';

CREATE TABLE artifacts (
  id            TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26),
  recording_id  TEXT NOT NULL REFERENCES recordings (id) ON DELETE CASCADE,
  stage_id      TEXT REFERENCES stages (id) ON DELETE SET NULL,
  kind          TEXT NOT NULL,
  object_key    TEXT NOT NULL UNIQUE,
  sha256        TEXT NOT NULL CHECK (length(sha256) = 64),
  size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
  content_type  TEXT NOT NULL,
  available     INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)),
  created_at    TEXT NOT NULL
) STRICT;

CREATE INDEX artifacts_recording_idx ON artifacts (recording_id, kind);

-- Append-only processing history, read by the UI (SSE) and kept after media cleanup.
CREATE TABLE recording_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  recording_id  TEXT NOT NULL REFERENCES recordings (id) ON DELETE CASCADE,
  stage_name    TEXT,
  level         TEXT NOT NULL CHECK (level IN ('debug', 'info', 'warning', 'error')),
  message       TEXT NOT NULL CHECK (length(message) <= 4000),
  created_at    TEXT NOT NULL
) STRICT;

CREATE INDEX recording_events_recording_idx ON recording_events (recording_id, id);
