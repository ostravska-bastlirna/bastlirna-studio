import 'server-only';

import { ulidSchema } from '@studio/contracts';
import {
  getRecordingProgress,
  getWorkerHealth,
  listEventsAfter,
  listRecentEvents,
  listRecordingProgress,
  type RecordingEventView,
  type RecordingProgressView,
  type WorkerHealthView,
} from '@studio/db';

import { readDatabase } from './database';

export type { RecordingEventView, RecordingProgressView, WorkerHealthView };

export const workerHealth = (): WorkerHealthView => getWorkerHealth(readDatabase());

export const parseRecordingId = (value: string): string | null => {
  const parsed = ulidSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
};

export const findRecording = (id: string): RecordingProgressView | null =>
  getRecordingProgress(readDatabase(), id);

export const recentEvents = (id: string): RecordingEventView[] =>
  listRecentEvents(readDatabase(), id);

export const eventsAfter = (id: string, afterId: number): RecordingEventView[] =>
  listEventsAfter(readDatabase(), id, afterId);

export const listRecordings = (): RecordingProgressView[] => listRecordingProgress(readDatabase());
