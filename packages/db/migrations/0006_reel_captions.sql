ALTER TABLE highlights ADD COLUMN segments_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(segments_json));

-- Timing is produced by the worker. Organizers edit only text, preserving sync.
-- No FK to highlights: preview regeneration replaces those rows atomically.
CREATE TABLE reel_captions (
  recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
  highlight_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  cues_json TEXT NOT NULL CHECK (json_valid(cues_json)),
  edited_by TEXT,
  PRIMARY KEY (recording_id, highlight_id)
) STRICT;

-- Completed workspaces are removed. A revision rebuilds local media and restores
-- the durable transcript; caption-only revisions also restore editorial decisions.
CREATE TABLE reel_revisions (
  recording_id TEXT PRIMARY KEY REFERENCES recordings(id) ON DELETE CASCADE,
  reuse_editorial INTEGER NOT NULL CHECK (reuse_editorial IN (0, 1))
) STRICT;
