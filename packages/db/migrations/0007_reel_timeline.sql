-- The source ranges actually used by the current preview, in playback order.
ALTER TABLE highlights ADD COLUMN playback_segments_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(playback_segments_json));

-- Keep edits independent of preview rows: regeneration atomically replaces highlights.
CREATE TABLE reel_timeline_edits (
  recording_id TEXT NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
  highlight_id TEXT NOT NULL,
  source_signature TEXT NOT NULL,
  segments_json TEXT NOT NULL CHECK (json_valid(segments_json)),
  PRIMARY KEY (recording_id, highlight_id)
) STRICT;
