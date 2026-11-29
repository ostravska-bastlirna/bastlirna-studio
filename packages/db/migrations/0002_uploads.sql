-- Resumable uploads (tusd). One row per uploaded part of a source; the worker turns
-- finished parts into `original_*` artifacts with a SHA-256 on first ingest.
-- Status: uploading → uploaded | rejected; any of them → removed (by the organizer or a
-- replacement after a lost resume). Only `uploaded` rows count for processing.

CREATE TABLE uploads (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 26),
  recording_id   TEXT NOT NULL REFERENCES recordings (id) ON DELETE CASCADE,
  role           TEXT NOT NULL CHECK (role IN ('camera', 'microphone', 'screen', 'video')),
  part           INTEGER NOT NULL CHECK (part BETWEEN 1 AND 99),
  -- Derived from the recording and upload IDs, never from the client's file name.
  object_key     TEXT NOT NULL UNIQUE,
  -- Shown to organizers only.
  file_name      TEXT NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  extension      TEXT NOT NULL CHECK (length(extension) BETWEEN 1 AND 5),
  size_bytes     INTEGER NOT NULL CHECK (size_bytes > 0),
  status         TEXT NOT NULL CHECK (status IN ('uploading', 'uploaded', 'rejected', 'removed')),
  status_reason  TEXT,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  finished_at    TEXT
) STRICT;

-- At most one live part per position; removed rows keep their history.
CREATE UNIQUE INDEX uploads_part_idx ON uploads (recording_id, role, part) WHERE status <> 'removed';
CREATE INDEX uploads_recording_idx ON uploads (recording_id, status);
