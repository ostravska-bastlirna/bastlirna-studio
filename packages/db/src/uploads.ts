import {
  fileExtension,
  objectKeyFor,
  REQUIRED_ROLES,
  ROLE_EXTENSIONS,
  type RecordingInput,
  type RecordingStatus,
  type UploadMetadata,
  type UploadRole,
} from '@studio/contracts';

import type { StudioDatabase } from './connection';
import { isoNow, newUlid } from './ids';
import {
  appendEvent,
  RecordingNotFoundError,
  startUpload,
  submitForProcessing,
  type SubmitResult,
} from './recordings';

export type UploadStatus = 'uploading' | 'uploaded' | 'rejected' | 'removed';

export type UploadRejection =
  | 'recording_not_found'
  | 'recording_locked'
  | 'role_not_needed'
  | 'unsupported_extension'
  | 'empty_file'
  | 'too_large'
  | 'part_taken';

export class UploadRejectedError extends Error {
  constructor(readonly code: UploadRejection) {
    super(`Upload rejected: ${code}`);
    this.name = 'UploadRejectedError';
  }
}

export type UploadView = {
  id: string;
  role: UploadRole;
  part: number;
  fileName: string;
  sizeBytes: number;
  status: UploadStatus;
  statusReason: string | null;
  createdAt: string;
  finishedAt: string | null;
};

type UploadRow = {
  id: string;
  recording_id: string;
  role: UploadRole;
  part: number;
  object_key: string;
  file_name: string;
  extension: string;
  size_bytes: number;
  status: UploadStatus;
  status_reason: string | null;
  created_at: string;
  finished_at: string | null;
};

const toView = (row: UploadRow): UploadView => ({
  id: row.id,
  role: row.role,
  part: row.part,
  fileName: row.file_name,
  sizeBytes: row.size_bytes,
  status: row.status,
  statusReason: row.status_reason,
  createdAt: row.created_at,
  finishedAt: row.finished_at,
});

/** Originals can change only before the recording is submitted. */
const OPEN_STATUSES: readonly RecordingStatus[] = ['DRAFT', 'UPLOADING'];

const openRecording = (db: StudioDatabase, id: string) => {
  const row = db.prepare('SELECT status, profile FROM recordings WHERE id = ?').get(id) as
    { status: RecordingStatus; profile: RecordingInput['profile'] } | undefined;

  if (!row) {
    throw new UploadRejectedError('recording_not_found');
  }

  if (!OPEN_STATUSES.includes(row.status)) {
    throw new UploadRejectedError('recording_locked');
  }

  return row;
};

type RegisterUploadInput = {
  metadata: UploadMetadata;
  sizeBytes: number;
  maxBytes: number;
  createdBy: string;
};

export type RegisteredUpload = { id: string; objectKey: string };

/**
 * Called by the tusd pre-create hook. Decides where the part is stored; the key comes
 * from the recording ID, role, part and a fresh ULID, never from the file name.
 */
export const registerUpload = (
  db: StudioDatabase,
  { metadata, sizeBytes, maxBytes, createdBy }: RegisterUploadInput,
): RegisteredUpload =>
  db
    .transaction((): RegisteredUpload => {
      const recording = openRecording(db, metadata.recordingId);

      if (!REQUIRED_ROLES[recording.profile].includes(metadata.role)) {
        throw new UploadRejectedError('role_not_needed');
      }

      const extension = fileExtension(metadata.filename);

      if (!extension || !(extension in ROLE_EXTENSIONS[metadata.role])) {
        throw new UploadRejectedError('unsupported_extension');
      }

      if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
        throw new UploadRejectedError('empty_file');
      }

      if (sizeBytes > maxBytes) {
        throw new UploadRejectedError('too_large');
      }

      const existing = db
        .prepare(
          `SELECT id, status FROM uploads WHERE recording_id = ? AND role = ? AND part = ? AND status <> 'removed'`,
        )
        .get(metadata.recordingId, metadata.role, metadata.part) as
        { id: string; status: UploadStatus } | undefined;
      const now = isoNow();

      if (existing?.status === 'uploaded') {
        throw new UploadRejectedError('part_taken');
      }

      if (existing) {
        // A lost resume (cleared browser storage) or a retry after a rejected file.
        db.prepare(
          `UPDATE uploads SET status = 'removed', status_reason = 'replaced', updated_at = ? WHERE id = ?`,
        ).run(now, existing.id);
      }

      if (recording.status === 'DRAFT') {
        startUpload(db, metadata.recordingId);
      }

      const id = newUlid();
      const objectKey = objectKeyFor({
        recordingId: metadata.recordingId,
        area: 'originals',
        segments: [
          metadata.role,
          `part-${String(metadata.part).padStart(2, '0')}-${id.toLowerCase()}.${extension}`,
        ],
      });

      db.prepare(
        `INSERT INTO uploads (id, recording_id, role, part, object_key, file_name, extension,
           size_bytes, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?)`,
      ).run(
        id,
        metadata.recordingId,
        metadata.role,
        metadata.part,
        objectKey,
        metadata.filename,
        extension,
        sizeBytes,
        createdBy,
        now,
        now,
      );
      appendEvent(db, {
        recordingId: metadata.recordingId,
        level: 'info',
        message: `upload started: ${metadata.role} part ${metadata.part}`,
      });

      return { id, objectKey };
    })
    .immediate();

const byKey = (db: StudioDatabase, objectKey: string) =>
  db.prepare('SELECT * FROM uploads WHERE object_key = ?').get(objectKey) as UploadRow | undefined;

/** Expected size and allowed extension of a part, for validation after it finished. */
export const findUploadByKey = (
  db: StudioDatabase,
  objectKey: string,
): (UploadView & { recordingId: string; extension: string }) | null => {
  const row = byKey(db, objectKey);

  return row ? { ...toView(row), recordingId: row.recording_id, extension: row.extension } : null;
};

type FinishUploadInput = {
  objectKey: string;
  sizeBytes: number;
  /** Null when the content is valid, otherwise why it cannot be processed. */
  rejection: string | null;
};

/** Called by the post-finish hook after the web app checked the stored file. */
export const finishUpload = (
  db: StudioDatabase,
  { objectKey, sizeBytes, rejection }: FinishUploadInput,
): UploadView | null =>
  db
    .transaction((): UploadView | null => {
      const row = byKey(db, objectKey);

      // Replaced or removed meanwhile: the finished object is an orphan for cleanup.
      if (!row || row.status !== 'uploading') {
        return row ? toView(row) : null;
      }

      const reason = rejection ?? (sizeBytes === row.size_bytes ? null : 'size_mismatch');
      const now = isoNow();

      db.prepare(
        `UPDATE uploads SET status = ?, status_reason = ?, finished_at = ?, updated_at = ? WHERE id = ?`,
      ).run(reason ? 'rejected' : 'uploaded', reason, now, now, row.id);
      appendEvent(db, {
        recordingId: row.recording_id,
        level: reason ? 'warning' : 'info',
        message: reason
          ? `upload rejected: ${row.role} part ${row.part} (${reason})`
          : `upload finished: ${row.role} part ${row.part}`,
      });

      return toView({
        ...row,
        status: reason ? 'rejected' : 'uploaded',
        status_reason: reason,
        finished_at: now,
      });
    })
    .immediate();

type RemoveUploadInput = { recordingId: string } & ({ uploadId: string } | { objectKey: string });

/** Removes a part before submission (organizer action or tus termination). */
export const removeUpload = (db: StudioDatabase, input: RemoveUploadInput): UploadView =>
  db
    .transaction((): UploadView => {
      openRecording(db, input.recordingId);
      const row = (
        'uploadId' in input
          ? db.prepare('SELECT * FROM uploads WHERE id = ?').get(input.uploadId)
          : byKey(db, input.objectKey)
      ) as UploadRow | undefined;

      if (!row || row.recording_id !== input.recordingId) {
        throw new UploadRejectedError('recording_not_found');
      }

      if (row.status !== 'removed') {
        db.prepare(
          `UPDATE uploads SET status = 'removed', status_reason = 'removed', updated_at = ? WHERE id = ?`,
        ).run(isoNow(), row.id);
      }

      return toView({ ...row, status: 'removed', status_reason: 'removed' });
    })
    .immediate();

export const listUploads = (db: StudioDatabase, recordingId: string): UploadView[] =>
  (
    db
      .prepare(
        `SELECT * FROM uploads WHERE recording_id = ? AND status <> 'removed' ORDER BY role, part`,
      )
      .all(recordingId) as UploadRow[]
  ).map(toView);

/** Object keys of parts that may have finished without their post-finish check. */
export const unverifiedUploadKeys = (db: StudioDatabase, recordingId: string): string[] =>
  (
    db
      .prepare(`SELECT object_key FROM uploads WHERE recording_id = ? AND status = 'uploading'`)
      .all(recordingId) as { object_key: string }[]
  ).map((row) => row.object_key);

export type UploadProblem =
  | { code: 'missing_role'; role: UploadRole }
  | { code: 'missing_part'; role: UploadRole; part: number }
  | { code: 'in_progress'; role: UploadRole; part: number }
  | { code: 'rejected'; role: UploadRole; part: number };

/** What still blocks processing; empty when every required source is complete. */
export const uploadProblems = (db: StudioDatabase, recordingId: string): UploadProblem[] => {
  const recording = db.prepare('SELECT profile FROM recordings WHERE id = ?').get(recordingId) as
    { profile: RecordingInput['profile'] } | undefined;

  if (!recording) {
    throw new RecordingNotFoundError(recordingId);
  }

  const uploads = listUploads(db, recordingId);
  const problems: UploadProblem[] = [];

  for (const role of REQUIRED_ROLES[recording.profile]) {
    const parts = uploads.filter((upload) => upload.role === role);

    if (parts.length === 0) {
      problems.push({ code: 'missing_role', role });
      continue;
    }

    const highest = Math.max(...parts.map((upload) => upload.part));

    for (let part = 1; part <= highest; part += 1) {
      const upload = parts.find((item) => item.part === part);

      if (!upload) {
        problems.push({ code: 'missing_part', role, part });
      } else if (upload.status === 'uploading') {
        problems.push({ code: 'in_progress', role, part });
      } else if (upload.status === 'rejected') {
        problems.push({ code: 'rejected', role, part });
      }
    }
  }

  return problems;
};

export class UploadsIncompleteError extends Error {
  constructor(readonly problems: UploadProblem[]) {
    super(`Uploads are incomplete: ${problems.map((problem) => problem.code).join(', ')}`);
    this.name = 'UploadsIncompleteError';
  }
}

type SubmitUploadsOptions = { pipelineVersion: string; maxAttempts: number };

/**
 * Queues the recording once every required part is uploaded and validated. Idempotent:
 * submitting an already queued recording returns it unchanged.
 */
export const submitUploads = (
  db: StudioDatabase,
  recordingId: string,
  options: SubmitUploadsOptions,
): SubmitResult =>
  db
    .transaction((): SubmitResult => {
      const row = db.prepare('SELECT status FROM recordings WHERE id = ?').get(recordingId) as
        { status: RecordingStatus } | undefined;

      if (!row) {
        throw new RecordingNotFoundError(recordingId);
      }

      if (OPEN_STATUSES.includes(row.status)) {
        const problems = uploadProblems(db, recordingId);

        if (problems.length > 0) {
          throw new UploadsIncompleteError(problems);
        }
      }

      return submitForProcessing(db, recordingId, options);
    })
    .immediate();
