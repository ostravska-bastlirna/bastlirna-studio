import {
  buildStagePlan,
  canTransitionRecording,
  type RecordingInput,
  recordingInputSchema,
  RENDER_PHASE_STAGES,
  type RecordingStatus,
  STAGE_NAMES,
  type StageName,
} from '@studio/contracts';

import type { StudioDatabase } from './connection';
import { isoNow, newUlid } from './ids';

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: RecordingStatus,
    readonly to: RecordingStatus,
  ) {
    super(`Recording cannot move from ${from} to ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export class RecordingNotFoundError extends Error {
  constructor(readonly recordingId: string) {
    super(`Recording ${recordingId} not found`);
    this.name = 'RecordingNotFoundError';
  }
}

/** Reels were requested, but no candidate is selected; approving would render none. */
export class NoReelsSelectedError extends Error {
  constructor(readonly recordingId: string) {
    super(`Recording ${recordingId} has no highlight selected for reels`);
    this.name = 'NoReelsSelectedError';
  }
}

type RecordingRow = {
  id: string;
  status: RecordingStatus;
  status_reason: string | null;
  profile: RecordingInput['profile'];
  mode: RecordingInput['mode'];
  input_json: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  revision: number;
};

export type StoredRecording = {
  id: string;
  status: RecordingStatus;
  statusReason: string | null;
  input: RecordingInput;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
};

const toRecording = (row: RecordingRow): StoredRecording => ({
  id: row.id,
  status: row.status,
  statusReason: row.status_reason,
  input: recordingInputSchema.parse(JSON.parse(row.input_json)),
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  revision: row.revision,
});

const requireRecording = (db: StudioDatabase, id: string): RecordingRow => {
  const row = db.prepare('SELECT * FROM recordings WHERE id = ?').get(id) as
    RecordingRow | undefined;

  if (!row) {
    throw new RecordingNotFoundError(id);
  }

  return row;
};

type AppendEventInput = {
  recordingId: string;
  stageName?: StageName | null;
  level: 'debug' | 'info' | 'warning' | 'error';
  message: string;
};

export const appendEvent = (db: StudioDatabase, event: AppendEventInput): void => {
  db.prepare(
    `INSERT INTO recording_events (recording_id, stage_name, level, message, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    event.recordingId,
    event.stageName ?? null,
    event.level,
    event.message.slice(0, 4000),
    isoNow(),
  );
};

const transition = (
  db: StudioDatabase,
  row: RecordingRow,
  to: RecordingStatus,
  reason: string | null,
): void => {
  if (!canTransitionRecording(row.status, to)) {
    throw new InvalidTransitionError(row.status, to);
  }

  const result = db
    .prepare(
      `UPDATE recordings SET status = ?, status_reason = ?, updated_at = ?, revision = revision + 1
       WHERE id = ? AND revision = ?`,
    )
    .run(to, reason, isoNow(), row.id, row.revision);

  if (result.changes !== 1) {
    throw new Error(`Recording ${row.id} changed concurrently`);
  }

  appendEvent(db, { recordingId: row.id, level: 'info', message: `status ${row.status} → ${to}` });
};

export const getRecording = (db: StudioDatabase, id: string): StoredRecording =>
  toRecording(requireRecording(db, id));

type CreateRecordingInput = { input: unknown; createdBy: string };

export const createRecording = (
  db: StudioDatabase,
  { input, createdBy }: CreateRecordingInput,
): StoredRecording => {
  const parsed = recordingInputSchema.parse(input);
  const id = newUlid();
  const now = isoNow();

  db.prepare(
    `INSERT INTO recordings (id, status, profile, mode, input_json, created_by, created_at, updated_at)
     VALUES (?, 'DRAFT', ?, ?, ?, ?, ?, ?)`,
  ).run(id, parsed.profile, parsed.mode, JSON.stringify(parsed), createdBy, now, now);

  return getRecording(db, id);
};

export const startUpload = (db: StudioDatabase, id: string): StoredRecording =>
  db
    .transaction(() => {
      const row = requireRecording(db, id);

      if (row.status !== 'UPLOADING') {
        transition(db, row, 'UPLOADING', null);
      }

      return getRecording(db, id);
    })
    .immediate();

type SubmitOptions = { pipelineVersion: string; maxAttempts: number };

export type SubmitResult = { recording: StoredRecording; created: boolean };

// Idempotent: a second submit of an already queued or processed recording is a no-op,
// which protects against double clicks and retried requests. Upload completeness is
// checked by the caller (TASK-013) before calling this.
export const submitForProcessing = (
  db: StudioDatabase,
  id: string,
  options: SubmitOptions,
): SubmitResult =>
  db
    .transaction((): SubmitResult => {
      const row = requireRecording(db, id);

      if (row.status !== 'UPLOADING') {
        if (row.status === 'DRAFT') {
          throw new InvalidTransitionError(row.status, 'QUEUED');
        }

        return { recording: toRecording(row), created: false };
      }

      const input = recordingInputSchema.parse(JSON.parse(row.input_json));
      const insert = db.prepare(
        `INSERT INTO stages (id, recording_id, name, ordinal, status, max_attempts, pipeline_version)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      );

      for (const name of buildStagePlan(input)) {
        insert.run(
          newUlid(),
          id,
          name,
          STAGE_NAMES.indexOf(name),
          options.maxAttempts,
          options.pipelineVersion,
        );
      }
      transition(db, row, 'QUEUED', null);

      return { recording: getRecording(db, id), created: true };
    })
    .immediate();

// Pending stages are cancelled at once; running stages get a cancellation flag that the
// worker observes on its next heartbeat and answers by killing the process tree.
export const requestCancel = (db: StudioDatabase, id: string, reason: string): StoredRecording =>
  db
    .transaction(() => {
      const row = requireRecording(db, id);

      transition(db, row, 'CANCELLED', reason);
      db.prepare(
        `UPDATE stages SET status = 'cancelled', finished_at = ? WHERE recording_id = ? AND status IN ('pending', 'failed')`,
      ).run(isoNow(), id);
      db.prepare(
        `UPDATE stages SET cancel_requested = 1 WHERE recording_id = ? AND status = 'running'`,
      ).run(id);

      return getRecording(db, id);
    })
    .immediate();

type RetryOptions = { extraAttempts: number };

// Retries only the failed stages; succeeded stages are never redone.
export const retryFailed = (
  db: StudioDatabase,
  id: string,
  { extraAttempts }: RetryOptions,
): StoredRecording =>
  db
    .transaction(() => {
      const row = requireRecording(db, id);

      transition(db, row, 'QUEUED', null);
      db.prepare(
        `UPDATE stages SET status = 'pending', error_json = NULL, finished_at = NULL,
           max_attempts = attempt + ?
         WHERE recording_id = ? AND status = 'failed'`,
      ).run(Math.max(1, Math.trunc(extraAttempts)), id);

      return getRecording(db, id);
    })
    .immediate();

/** An organizer accepts findings left as FAILED by an older quality-check worker.
 * Only check_failed is overridable; completed media stays intact and later stages run.
 */
export const acceptQualityFindings = (
  db: StudioDatabase,
  id: string,
  actor: string,
): StoredRecording =>
  db
    .transaction(() => {
      const row = requireRecording(db, id);
      const check = db
        .prepare(
          `SELECT id, ordinal FROM stages WHERE recording_id = ? AND name = 'check'
       AND status = 'failed' AND cancel_requested = 0
       AND json_extract(error_json, '$.code') = 'check_failed'`,
        )
        .get(id) as { id: string; ordinal: number } | undefined;

      if (
        row.status !== 'FAILED' ||
        !check ||
        db
          .prepare(
            `SELECT 1 FROM stages WHERE recording_id = ? AND (
         cancel_requested = 1 OR
         (ordinal < ? AND status <> 'succeeded') OR
         (ordinal > ? AND status <> 'pending'))`,
          )
          .get(id, check.ordinal, check.ordinal)
      ) {
        throw new InvalidTransitionError(row.status, 'QUEUED');
      }

      db.prepare(
        `UPDATE stages SET status = 'succeeded', error_json = NULL, progress_json = NULL,
       lease_owner = NULL, lease_expires_at = NULL, finished_at = ? WHERE id = ?`,
      ).run(isoNow(), check.id);
      appendEvent(db, {
        recordingId: id,
        stageName: 'check',
        level: 'warning',
        message: `quality findings (check_failed) accepted by ${actor.slice(0, 200)}`,
      });
      transition(db, row, 'QUEUED', 'quality findings accepted by organizer');
      return getRecording(db, id);
    })
    .immediate();

// Explicit downstream invalidation when an input changes (for example an edited
// transcript): the given stage and every later finished stage run again.
export const invalidateFrom = (
  db: StudioDatabase,
  id: string,
  stageName: StageName,
): StoredRecording =>
  db
    .transaction(() => {
      const row = requireRecording(db, id);
      const target = row.status === 'FAILED' ? 'QUEUED' : 'PROCESSING';
      const from = db
        .prepare('SELECT ordinal FROM stages WHERE recording_id = ? AND name = ?')
        .get(id, stageName) as { ordinal: number } | undefined;

      if (!from) {
        throw new Error(`Recording ${id} has no stage ${stageName}`);
      }

      if (
        db.prepare(`SELECT 1 FROM stages WHERE recording_id = ? AND status = 'running'`).get(id)
      ) {
        throw new Error(`Recording ${id} has a running stage; cancel or wait before invalidating`);
      }

      // Already queued or processing recordings simply pick up the reset stages.
      if (row.status !== 'QUEUED' && row.status !== 'PROCESSING') {
        transition(db, row, target, `invalidated from ${stageName}`);
      }

      db.prepare(
        `UPDATE stages SET status = 'pending', error_json = NULL, progress_json = NULL,
           started_at = NULL, finished_at = NULL, max_attempts = max(max_attempts, attempt + 1)
         WHERE recording_id = ? AND ordinal >= ? AND status IN ('succeeded', 'failed', 'invalidated')`,
      ).run(id, from.ordinal);
      appendEvent(db, {
        recordingId: id,
        stageName,
        level: 'info',
        message: `invalidated ${stageName} and later stages`,
      });

      return getRecording(db, id);
    })
    .immediate();

export type StoredStage = {
  id: string;
  name: StageName;
  ordinal: number;
  status: string;
  attempt: number;
  maxAttempts: number;
  cancelRequested: boolean;
};

export const listStages = (db: StudioDatabase, recordingId: string): StoredStage[] =>
  (
    db
      .prepare(
        `SELECT id, name, ordinal, status, attempt, max_attempts, cancel_requested
         FROM stages WHERE recording_id = ? ORDER BY ordinal`,
      )
      .all(recordingId) as {
      id: string;
      name: StageName;
      ordinal: number;
      status: string;
      attempt: number;
      max_attempts: number;
      cancel_requested: number;
    }[]
  ).map((row) => ({
    id: row.id,
    name: row.name,
    ordinal: row.ordinal,
    status: row.status,
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    cancelRequested: row.cancel_requested === 1,
  }));

/**
 * Organizer approval: the pending review stage succeeds and processing continues with
 * the render phase. Mirrors `approve_review` in workers/media (used by the automatic gate).
 */
export const approveReview = (db: StudioDatabase, id: string, actor: string): StoredRecording =>
  db
    .transaction(() => {
      const row = requireRecording(db, id);

      if (row.status !== 'AWAITING_REVIEW') {
        throw new InvalidTransitionError(row.status, 'RENDERING');
      }

      const review = db
        .prepare(
          `SELECT id, ordinal, status FROM stages WHERE recording_id = ? AND name = 'review'`,
        )
        .get(id) as { id: string; ordinal: number; status: string } | undefined;

      if (!review || review.status !== 'pending') {
        throw new InvalidTransitionError(row.status, 'RENDERING');
      }

      // The worker's reels stage would fail on an empty selection; stop it here instead.
      const reels = db
        .prepare(
          `SELECT
             EXISTS (SELECT 1 FROM stages WHERE recording_id = ? AND name = 'reels'
                     AND status <> 'succeeded') AS pending,
             EXISTS (SELECT 1 FROM highlights WHERE recording_id = ? AND selected = 1) AS chosen`,
        )
        .get(id, id) as { pending: number; chosen: number };

      if (reels.pending === 1 && reels.chosen === 0) {
        throw new NoReelsSelectedError(id);
      }

      const now = isoNow();

      db.prepare(
        `UPDATE stages SET status = 'succeeded', attempt = attempt + 1, started_at = ?, finished_at = ?,
           lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`,
      ).run(now, now, review.id);

      const next = db
        .prepare(
          `SELECT name FROM stages WHERE recording_id = ? AND ordinal > ? AND status <> 'succeeded'
           ORDER BY ordinal LIMIT 1`,
        )
        .get(id, review.ordinal) as { name: StageName } | undefined;
      const target: RecordingStatus = !next
        ? 'COMPLETED'
        : (RENDER_PHASE_STAGES as readonly string[]).includes(next.name)
          ? 'RENDERING'
          : 'PROCESSING';

      transition(db, row, target, null);
      appendEvent(db, {
        recordingId: id,
        stageName: 'review',
        level: 'info',
        message: `review approved by ${actor.slice(0, 80)}`,
      });

      return getRecording(db, id);
    })
    .immediate();

/**
 * Cascades to jobs, uploads, artifacts and events. A running worker loses its lease
 * and stops on its next heartbeat. Storage cleanup is durable and asynchronous.
 */
export const deleteRecording = (db: StudioDatabase, id: string): void =>
  db
    .transaction(() => {
      if (!db.prepare('SELECT 1 FROM recordings WHERE id = ?').get(id)) {
        return;
      }

      const grace = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const running = db
        .prepare(
          `SELECT max(lease_expires_at) AS expires FROM stages WHERE recording_id = ? AND status = 'running'`,
        )
        .get(id) as { expires: string | null };
      const after = running.expires && running.expires > grace ? running.expires : grace;

      db.prepare('INSERT INTO recording_deletions (recording_id, cleanup_after) VALUES (?, ?)').run(
        id,
        after,
      );
      db.prepare('DELETE FROM recordings WHERE id = ?').run(id);
    })
    .immediate();
