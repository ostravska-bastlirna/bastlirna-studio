import { RECORDING_STATUSES, type RecordingStatus } from '@studio/contracts';

import type { StudioDatabase } from './connection';
import { getWorkerHealth } from './workers';

/** Indexed live objects, not total filesystem use or a remote bucket's quota. */
export const getStudioOverview = (db: StudioDatabase) => {
  const recordings = Object.fromEntries(RECORDING_STATUSES.map((status) => [status, 0])) as Record<
    RecordingStatus,
    number
  >;
  for (const row of db
    .prepare('SELECT status, COUNT(*) AS count FROM recordings GROUP BY status')
    .all() as { status: RecordingStatus; count: number }[]) {
    recordings[row.status] = row.count;
  }
  const storage = db
    .prepare(
      `SELECT COUNT(*) AS artifactCount,
    COALESCE(SUM(size_bytes), 0) AS totalBytes,
    COALESCE(SUM(CASE WHEN kind LIKE 'original_%' THEN size_bytes ELSE 0 END), 0) AS originalBytes,
    COALESCE(SUM(CASE WHEN kind = 'preview' THEN size_bytes ELSE 0 END), 0) AS previewBytes,
    COALESCE(SUM(CASE WHEN kind NOT LIKE 'original_%' AND kind <> 'preview' THEN size_bytes ELSE 0 END), 0) AS outputBytes
    FROM artifacts WHERE available = 1`,
    )
    .get() as {
    totalBytes: number;
    originalBytes: number;
    previewBytes: number;
    outputBytes: number;
    artifactCount: number;
  };
  return { recordings, storage, worker: getWorkerHealth(db) };
};

export type StudioOverview = ReturnType<typeof getStudioOverview>;
