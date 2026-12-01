-- Reel candidates shown in review. The worker writes them in the `previews` stage
-- (validated against the transcript, AI's best ones preselected); organizers change
-- `selected` while the recording awaits review; the `reels` stage renders the selected
-- rows. `preview_key` is the object key of the half-size preview clip.

CREATE TABLE highlights (
  recording_id  TEXT NOT NULL REFERENCES recordings (id) ON DELETE CASCADE,
  id            TEXT NOT NULL CHECK (id GLOB 'H[0-9][0-9]*' AND length(id) <= 8),
  position      INTEGER NOT NULL CHECK (position >= 0),
  slug          TEXT NOT NULL CHECK (length(slug) BETWEEN 1 AND 80),
  title         TEXT NOT NULL,
  hook          TEXT NOT NULL,
  start         REAL NOT NULL CHECK (start >= 0),
  "end"         REAL NOT NULL CHECK ("end" > start),
  selected      INTEGER NOT NULL CHECK (selected IN (0, 1)),
  preview_key   TEXT,
  updated_by    TEXT,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (recording_id, id)
) STRICT;
