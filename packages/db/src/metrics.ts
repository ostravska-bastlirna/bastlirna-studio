import {
  RECORDING_STATUSES,
  STAGE_NAMES,
  STAGE_STATUSES,
  UPLOAD_ROLES,
  type RecordingStatus,
  type StageName,
  type StageStatus,
} from '@studio/contracts';

import type { StudioDatabase } from './connection';
import { getWorkerHealth, type WorkerHealthView } from './workers';

const UPLOAD_STATUSES = ['uploading', 'uploaded', 'rejected', 'removed'] as const;

/**
 * Low-cardinality operational numbers for Prometheus. Only counts, sums, ages and fixed
 * enum labels: never recording IDs, file names, speakers or titles.
 */
export type StudioMetrics = {
  recordings: Record<RecordingStatus, number>;
  stages: { stage: StageName; status: StageStatus; count: number }[];
  stageSeconds: { stage: StageName; count: number; sum: number }[];
  uploads: { status: (typeof UPLOAD_STATUSES)[number]; count: number; bytes: number }[];
  uploadRoles: { role: (typeof UPLOAD_ROLES)[number]; bytes: number }[];
  artifactBytes: number;
  artifactCount: number;
  oldestQueuedSeconds: number;
  worker: WorkerHealthView;
};

const ageSeconds = (iso: string | undefined, now: Date) =>
  iso ? Math.max(0, (now.getTime() - Date.parse(iso)) / 1000) : 0;

export const collectMetrics = (db: StudioDatabase, now = new Date()): StudioMetrics => {
  const recordings = Object.fromEntries(RECORDING_STATUSES.map((status) => [status, 0])) as Record<
    RecordingStatus,
    number
  >;

  for (const row of db
    .prepare('SELECT status, COUNT(*) AS count FROM recordings GROUP BY status')
    .all() as { status: RecordingStatus; count: number }[]) {
    recordings[row.status] = row.count;
  }

  const stageCounts = new Map<string, number>();

  for (const row of db
    .prepare('SELECT name, status, COUNT(*) AS count FROM stages GROUP BY name, status')
    .all() as { name: string; status: string; count: number }[]) {
    stageCounts.set(`${row.name}:${row.status}`, row.count);
  }

  const stageSeconds = new Map(
    (
      db
        .prepare(
          `SELECT name, COUNT(*) AS count,
                  SUM((julianday(finished_at) - julianday(started_at)) * 86400.0) AS sum
           FROM stages
           WHERE status = 'succeeded' AND started_at IS NOT NULL AND finished_at IS NOT NULL
           GROUP BY name`,
        )
        .all() as { name: string; count: number; sum: number | null }[]
    ).map((row) => [row.name, row]),
  );

  const uploads = new Map(
    (
      db
        .prepare(
          `SELECT status, COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes
           FROM uploads GROUP BY status`,
        )
        .all() as { status: string; count: number; bytes: number }[]
    ).map((row) => [row.status, row]),
  );

  const roleBytes = new Map(
    (
      db
        .prepare(
          `SELECT role, COALESCE(SUM(size_bytes), 0) AS bytes
           FROM uploads WHERE status = 'uploaded' GROUP BY role`,
        )
        .all() as { role: string; bytes: number }[]
    ).map((row) => [row.role, row.bytes]),
  );

  const artifacts = db
    .prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes
       FROM artifacts WHERE available = 1`,
    )
    .get() as { count: number; bytes: number };

  const oldestQueued = db
    .prepare(`SELECT MIN(updated_at) AS at FROM recordings WHERE status = 'QUEUED'`)
    .get() as { at: string | null };

  return {
    recordings,
    stages: STAGE_NAMES.flatMap((stage) =>
      STAGE_STATUSES.map((status) => ({
        stage,
        status,
        count: stageCounts.get(`${stage}:${status}`) ?? 0,
      })),
    ),
    stageSeconds: STAGE_NAMES.map((stage) => ({
      stage,
      count: stageSeconds.get(stage)?.count ?? 0,
      sum: stageSeconds.get(stage)?.sum ?? 0,
    })),
    uploads: UPLOAD_STATUSES.map((status) => ({
      status,
      count: uploads.get(status)?.count ?? 0,
      bytes: uploads.get(status)?.bytes ?? 0,
    })),
    uploadRoles: UPLOAD_ROLES.map((role) => ({ role, bytes: roleBytes.get(role) ?? 0 })),
    artifactBytes: artifacts.bytes,
    artifactCount: artifacts.count,
    oldestQueuedSeconds: ageSeconds(oldestQueued.at ?? undefined, now),
    worker: getWorkerHealth(db, now),
  };
};

export const WORKER_STATES = ['ready', 'paused', 'silent', 'unknown'] as const;
