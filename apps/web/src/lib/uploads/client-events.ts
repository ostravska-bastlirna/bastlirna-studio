import { z } from 'zod';

import { ulidSchema, uploadRoleSchema } from '@studio/contracts';

/** What the browser reports about an upload; the server logs it next to its own view. */
export const UPLOAD_CLIENT_EVENTS = [
  'started',
  'progress',
  'retrying',
  'failed',
  'finished',
  'stalled',
  'restarted',
  'paused',
  'resumed',
  'removed',
  'offline',
  'online',
  'hidden',
  'visible',
  'wake_lock_denied',
] as const;

export type UploadClientEvent = (typeof UPLOAD_CLIENT_EVENTS)[number];

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const uploadClientEventSchema = z
  .object({
    event: z.enum(UPLOAD_CLIENT_EVENTS),
    recordingId: ulidSchema,
    role: uploadRoleSchema,
    part: z.number().int().min(1).max(999),
    sizeBytes: count,
    sentBytes: count,
    attempt: z.number().int().min(0).max(100).optional(),
    delayMs: count.optional(),
    status: z.number().int().min(0).max(999).optional(),
    code: z
      .string()
      .regex(/^[a-z_]{1,40}$/)
      .optional(),
    stalledMs: count.optional(),
    online: z.boolean().optional(),
    visible: z.boolean().optional(),
    effectiveType: z
      .string()
      .regex(/^[a-z0-9-]{1,10}$/)
      .optional(),
  })
  .strict();

export type UploadClientEventBody = z.infer<typeof uploadClientEventSchema>;
