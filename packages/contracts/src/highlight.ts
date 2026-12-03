import { z } from 'zod';

import { hasPositiveDuration, POSITIVE_DURATION_MESSAGE, timeRangeShape } from './time-range';
import { sentenceIdSchema } from './transcript';

export const highlightSegmentSchema = z
  .strictObject({
    startSentenceId: sentenceIdSchema,
    endSentenceId: sentenceIdSchema,
    ...timeRangeShape,
  })
  .refine(hasPositiveDuration, POSITIVE_DURATION_MESSAGE);

export const captionCueSchema = z
  .strictObject({
    ...timeRangeShape,
    text: z.string().trim().max(300),
  })
  .refine(hasPositiveDuration, POSITIVE_DURATION_MESSAGE);
export const captionTrackSchema = z.array(captionCueSchema).max(1000);
export type CaptionCue = z.infer<typeof captionCueSchema>;

/** Manual source ranges and exclusions on a reel's spoken timeline. */
export const reelTimelineRangeSchema = z
  .strictObject(timeRangeShape)
  .refine(hasPositiveDuration, POSITIVE_DURATION_MESSAGE);
export const reelTimelineRangesSchema = z.array(reelTimelineRangeSchema).min(1).max(100);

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
    segments: z.array(highlightSegmentSchema).min(1).max(30).optional(),
  })
  .refine(hasPositiveDuration, POSITIVE_DURATION_MESSAGE);

export const highlightListSchema = z.strictObject({
  version: z.literal(1),
  highlights: z.array(highlightSchema),
});

export type Highlight = z.infer<typeof highlightSchema>;
export type HighlightList = z.infer<typeof highlightListSchema>;
