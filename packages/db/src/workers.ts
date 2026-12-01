import type { StudioDatabase } from './connection';

export const ADMISSION_REASONS = [
  'low_disk',
  'workspace_full',
  'low_memory',
  'high_load',
  // Host scheduler lease (watcher-agents): another heavy job holds the shared resource,
  // or the scheduler does not answer.
  'scheduler_busy',
  'scheduler_unavailable',
] as const;
export type AdmissionReason = (typeof ADMISSION_REASONS)[number];

/**
 * What the worker side looks like to the UI:
 * - `ready`: at least one worker reports and admits new work,
 * - `paused`: workers report, but every one has paused admission (see `reasons`),
 * - `silent`: workers reported before, but none within its own `stale_after`,
 * - `unknown`: no worker has ever reported.
 */
export type WorkerHealthView = {
  state: 'ready' | 'paused' | 'silent' | 'unknown';
  reasons: AdmissionReason[];
  seenAt: string | null;
};

type WorkerRow = {
  admission: 'open' | 'paused';
  reasons_json: string;
  seen_at: string;
  stale_after: string;
};

const isReason = (value: unknown): value is AdmissionReason =>
  typeof value === 'string' && (ADMISSION_REASONS as readonly string[]).includes(value);

export const getWorkerHealth = (db: StudioDatabase, now = new Date()): WorkerHealthView => {
  const rows = db
    .prepare(
      `SELECT admission, reasons_json, seen_at, stale_after FROM worker_status
       ORDER BY seen_at DESC`,
    )
    .all() as WorkerRow[];

  if (rows.length === 0) {
    return { state: 'unknown', reasons: [], seenAt: null };
  }

  const stamp = now.toISOString();
  const live = rows.filter((row) => row.stale_after > stamp);
  const seenAt = rows[0]?.seen_at ?? null;

  if (live.length === 0) {
    return { state: 'silent', reasons: [], seenAt };
  }

  if (live.some((row) => row.admission === 'open')) {
    return { state: 'ready', reasons: [], seenAt };
  }

  const reasons = new Set<AdmissionReason>();

  for (const row of live) {
    const parsed = JSON.parse(row.reasons_json) as unknown;

    if (Array.isArray(parsed)) {
      parsed.filter(isReason).forEach((reason) => reasons.add(reason));
    }
  }

  return { state: 'paused', reasons: [...reasons], seenAt };
};
