import type { StudioDatabase } from './connection';

export type ArtifactView = {
  id: string;
  kind: string;
  objectKey: string;
  fileName: string;
  sizeBytes: number;
  contentType: string;
  createdAt: string;
};

type ArtifactRow = {
  id: string;
  kind: string;
  object_key: string;
  size_bytes: number;
  content_type: string;
  created_at: string;
};

const toView = (row: ArtifactRow): ArtifactView => ({
  id: row.id,
  kind: row.kind,
  objectKey: row.object_key,
  fileName: row.object_key.split('/').at(-1) ?? row.object_key,
  sizeBytes: row.size_bytes,
  contentType: row.content_type,
  createdAt: row.created_at,
});

const COLUMNS = 'id, kind, object_key, size_bytes, content_type, created_at';

/** Available outputs and previews of a recording (originals excluded), newest first per kind. */
export const listOutputs = (db: StudioDatabase, recordingId: string): ArtifactView[] =>
  (
    db
      .prepare(
        `SELECT ${COLUMNS} FROM artifacts
         WHERE recording_id = ? AND available = 1 AND kind NOT LIKE 'original_%'
         ORDER BY kind, object_key`,
      )
      .all(recordingId) as ArtifactRow[]
  ).map(toView);

export const getArtifact = (
  db: StudioDatabase,
  recordingId: string,
  artifactId: string,
): ArtifactView | null => {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM artifacts WHERE id = ? AND recording_id = ? AND available = 1`)
    .get(artifactId, recordingId) as ArtifactRow | undefined;

  return row ? toView(row) : null;
};
