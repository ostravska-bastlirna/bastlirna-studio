import { z } from 'zod';

import { hasPositiveDuration, POSITIVE_DURATION_MESSAGE, timeRangeShape } from './time-range';
import { sentenceIdSchema } from './transcript';

export const highlightSchema = z
  .strictObject({
    id: z.string().regex(/^H[0-9]{2,}$/),
    slug: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      .max(80),
    startSentenceId: sentenceIdSchema,
    endSentenceId: sentenceIdSchema,
    ...timeRangeShape,
    hook: z.string().trim().min(1).max(200),
    title: z.string().trim().min(1).max(100),
    caption: z.string().trim().max(2200),
    keywords: z.array(z.string().trim().min(1).max(40)).max(10),
    selected: z.boolean(),
  })
  .refine(hasPositiveDuration, POSITIVE_DURATION_MESSAGE);

export const highlightListSchema = z.strictObject({
  version: z.literal(1),
  highlights: z.array(highlightSchema),
});

export type Highlight = z.infer<typeof highlightSchema>;
export type HighlightList = z.infer<typeof highlightListSchema>;
