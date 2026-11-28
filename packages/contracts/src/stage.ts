import { z } from 'zod';

import { isoDateTimeSchema, ulidSchema } from './primitives';

// Studio job stages in execution order (PLAN.md § State machine).
export const STAGE_NAMES = [
  'ingest',
  'join',
  'probe',
  'proxy',
  'audio',
  'sync',
  'transcript',
  'ai_editorial',
  'edit_plan',
  'highlights',
  'previews',
  'review',
  'layout',
  'brand',
  'render',
  'reels',
  'check',
  'metadata',
  'persist',
] as const;

export const STAGE_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'invalidated',
] as const;

export const stageNameSchema = z.enum(STAGE_NAMES);
export const stageStatusSchema = z.enum(STAGE_STATUSES);

// Only reported when the stage can measure it; never estimated.
export const stageProgressSchema = z.strictObject({
  completed: z.number().finite().nonnegative(),
  total: z.number().finite().positive(),
  unit: z.enum(['seconds', 'frames', 'items', 'bytes']),
});

export const stageErrorSchema = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  message: z.string().max(2000),
});

export const stageSchema = z.strictObject({
  id: ulidSchema,
  recordingId: ulidSchema,
  name: stageNameSchema,
  status: stageStatusSchema,
  attempt: z.int().nonnegative(),
  leaseOwner: z.string().max(200).nullable(),
  leaseExpiresAt: isoDateTimeSchema.nullable(),
  heartbeatAt: isoDateTimeSchema.nullable(),
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  cancelRequested: z.boolean(),
  progress: stageProgressSchema.nullable(),
  error: stageErrorSchema.nullable(),
  pipelineVersion: z.string().min(1).max(64),
});

export type StageName = z.infer<typeof stageNameSchema>;
export type StageStatus = z.infer<typeof stageStatusSchema>;
export type StageProgress = z.infer<typeof stageProgressSchema>;
export type StageError = z.infer<typeof stageErrorSchema>;
export type Stage = z.infer<typeof stageSchema>;
