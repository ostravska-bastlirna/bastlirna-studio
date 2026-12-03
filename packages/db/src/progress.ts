import type { ProcessingProfile, RecordingStatus, StageName, StageStatus } from '@studio/contracts';

import type { StudioDatabase } from './connection';

export type StageProgressView = {
  name: StageName;
  status: StageStatus;
  attempt: number;
  maxAttempts: number;
  progress: {
    completed: number;
    total: number;
    unit: 'seconds' | 'frames' | 'items' | 'bytes';
  } | null;
  errorCode: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  heartbeatAt: string | null;
};

export type RecordingEventView = {
  id: number;
  stageName: StageName | null;
  level: 'debug' | 'info' | 'warning' | 'error';
  message: string;
  createdAt: string;
};

export type RecordingProgressView = {
  id: string;
  status: RecordingStatus;
  statusReason: string | null;
  talkTitle: string;
  speakerName: string;
  eventName: string;
  eventDate: string;
  profile: ProcessingProfile;
  mode: string;
  updatedAt: string;
  revision: number;
  stages: StageProgressView[];
};

type StageRow = {
  name: StageName;
  status: StageStatus;
  attempt: number;
  max_attempts: number;
  progress_json: string | null;
  error_json: string | null;
  started_at: string | null;
  finished_at: string | null;
  heartbeat_at: string | null;
};

type RecordingRow = {
  id: string;
  status: RecordingStatus;
  status_reason: string | null;
  profile: ProcessingProfile;
  mode: string;
  input_json: string;
  updated_at: string;
  revision: number;
};

const parse = <T>(json: string | null): T | null => (json ? (JSON.parse(json) as T) : null);

const toView = (db: StudioDatabase, row: RecordingRow): RecordingProgressView => {
  const input = JSON.parse(row.input_json) as Record<string, unknown>;
  const stages = (
    db
      .prepare(
        `SELECT name, status, attempt, max_attempts, progress_json, error_json, started_at, finished_at,
                heartbeat_at
         FROM stages WHERE recording_id = ? ORDER BY ordinal`,
      )
      .all(row.id) as StageRow[]
  ).map((stage) => ({
    name: stage.name,
    status: stage.status,
    attempt: stage.attempt,
    maxAttempts: stage.max_attempts,
    progress: parse<StageProgressView['progress']>(stage.progress_json),
    errorCode: parse<{ code: string }>(stage.error_json)?.code ?? null,
    startedAt: stage.started_at,
    finishedAt: stage.finished_at,
    heartbeatAt: stage.heartbeat_at,
  }));

  return {
    id: row.id,
    status: row.status,
    statusReason: row.status_reason,
    talkTitle: String(input.talkTitle ?? ''),
    speakerName: String(input.speakerName ?? ''),
    eventName: String(input.eventName ?? ''),
    eventDate: String(input.eventDate ?? ''),
    profile: row.profile,
    mode: row.mode,
    updatedAt: row.updated_at,
    revision: row.revision,
    stages,
  };
};

const SELECT_RECORDING = `SELECT id, status, status_reason, profile, mode, input_json, updated_at, revision FROM recordings`;

export const getRecordingProgress = (
  db: StudioDatabase,
  id: string,
): RecordingProgressView | null => {
  const row = db.prepare(`${SELECT_RECORDING} WHERE id = ?`).get(id) as RecordingRow | undefined;

  return row ? toView(db, row) : null;
};

export const listRecordingProgress = (db: StudioDatabase, limit = 50): RecordingProgressView[] =>
  (
    db
      .prepare(`${SELECT_RECORDING} ORDER BY updated_at DESC LIMIT ?`)
      .all(Math.min(limit, 200)) as RecordingRow[]
  ).map((row) => toView(db, row));

/**
 * How many times a stage ended in a final failure (the worker logs one `error` event per
 * failure that stops the recording; retries within the attempt budget are warnings).
 */
export const countStageFailures = (
  db: StudioDatabase,
  recordingId: string,
  stageName: StageName,
): number =>
  (
    db
      .prepare(
        `SELECT count(*) AS n FROM recording_events
         WHERE recording_id = ? AND stage_name = ? AND level = 'error'`,
      )
      .get(recordingId, stageName) as { n: number }
  ).n;

/** Events newer than `afterId` (SSE resumes from Last-Event-ID), oldest first. */
export const listEventsAfter = (
  db: StudioDatabase,
  recordingId: string,
  afterId: number,
  limit = 100,
): RecordingEventView[] =>
  (
    db
      .prepare(
        `SELECT id, stage_name, level, message, created_at FROM recording_events
         WHERE recording_id = ? AND id > ? ORDER BY id ASC LIMIT ?`,
      )
      .all(recordingId, afterId, Math.min(limit, 500)) as {
      id: number;
      stage_name: StageName | null;
      level: RecordingEventView['level'];
      message: string;
      created_at: string;
    }[]
  ).map((event) => ({
    id: event.id,
    stageName: event.stage_name,
    level: event.level,
    message: event.message,
    createdAt: event.created_at,
  }));

/** The latest `count` events, oldest first (initial page load). */
export const listRecentEvents = (
  db: StudioDatabase,
  recordingId: string,
  count = 40,
): RecordingEventView[] => {
  const oldest = db
    .prepare(
      `SELECT min(id) AS id FROM (
         SELECT id FROM recording_events WHERE recording_id = ? ORDER BY id DESC LIMIT ?
       )`,
    )
    .get(recordingId, Math.min(count, 500)) as { id: number | null };

  return oldest.id === null ? [] : listEventsAfter(db, recordingId, oldest.id - 1, count);
};
