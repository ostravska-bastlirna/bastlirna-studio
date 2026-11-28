import { z } from 'zod';

// Recording lifecycle states (PLAN.md § State machine).
export const RECORDING_STATUSES = [
  'DRAFT',
  'UPLOADING',
  'QUEUED',
  'PROCESSING',
  'AWAITING_REVIEW',
  'RENDERING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;

export const recordingStatusSchema = z.enum(RECORDING_STATUSES);

export type RecordingStatus = z.infer<typeof recordingStatusSchema>;

export const TERMINAL_RECORDING_STATUSES = [
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const satisfies readonly RecordingStatus[];

export const isRecordingStatus = (value: unknown): value is RecordingStatus =>
  recordingStatusSchema.safeParse(value).success;

export const isTerminalRecordingStatus = (status: RecordingStatus): boolean =>
  (TERMINAL_RECORDING_STATUSES as readonly RecordingStatus[]).includes(status);
