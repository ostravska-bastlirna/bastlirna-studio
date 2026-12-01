-- Worker liveness and admission, written by the worker and read by the UI so that a
-- queued recording that does not start shows why (paused admission or a silent worker).
-- One row per worker ID. `reasons_json` is a JSON array of admission reason codes
-- (low_disk, workspace_full, low_memory, high_load); empty when admission is open.
-- `stale_after` is set by the worker from its own reporting interval: a row older than
-- that means the worker stopped reporting.

CREATE TABLE worker_status (
  worker_id     TEXT PRIMARY KEY NOT NULL CHECK (length(worker_id) BETWEEN 1 AND 128),
  admission     TEXT NOT NULL CHECK (admission IN ('open', 'paused')),
  reasons_json  TEXT NOT NULL CHECK (json_valid(reasons_json) AND json_type(reasons_json) = 'array'),
  seen_at       TEXT NOT NULL,
  stale_after   TEXT NOT NULL,
  -- Last time `admission` or `reasons_json` changed.
  changed_at    TEXT NOT NULL
) STRICT;
