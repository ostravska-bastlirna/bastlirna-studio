-- Durable storage cleanup requests survive the recording's cascading deletion.
-- Wait beyond any running lease and allow in-flight tus requests to settle.
CREATE TABLE recording_deletions (
  recording_id TEXT PRIMARY KEY NOT NULL CHECK (length(recording_id) = 26),
  cleanup_after TEXT NOT NULL
) STRICT;
