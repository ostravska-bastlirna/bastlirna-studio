import { z } from 'zod';

import { hasPositiveDuration, POSITIVE_DURATION_MESSAGE, timeRangeShape } from './time-range';

// Types follow the editorial concepts documented by agent-cut (see docs/upstream.md).
// `keep` protects a range from automatic cuts.
export const EDIT_DECISION_TYPES = [
  'trim',
  'tech',
  'slip',
  'repeat',
  'pause',
  'other',
  'keep',
] as const;
export const EDIT_DECISION_SOURCES = ['auto', 'ai', 'human'] as const;
export const EDIT_DECISION_STATUSES = ['proposed', 'approved', 'rejected'] as const;

export const editDecisionSchema = z
  .strictObject({
    id: z.string().regex(/^E[0-9]{3,}$/),
    type: z.enum(EDIT_DECISION_TYPES),
    ...timeRangeShape,
    reason: z.string().trim().min(1).max(500),
    source: z.enum(EDIT_DECISION_SOURCES),
    status: z.enum(EDIT_DECISION_STATUSES),
  })
  .refine(hasPositiveDuration, POSITIVE_DURATION_MESSAGE);

export const editDecisionListSchema = z.strictObject({
  version: z.literal(1),
  decisions: z.array(editDecisionSchema),
});

export type EditDecision = z.infer<typeof editDecisionSchema>;
export type EditDecisionList = z.infer<typeof editDecisionListSchema>;
