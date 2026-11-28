import { z } from 'zod';

import { hasPositiveDuration, POSITIVE_DURATION_MESSAGE, timeRangeShape } from './time-range';

export const SENTENCE_ID_PATTERN = '^S[0-9]{4,}$';

export const sentenceIdSchema = z.string().regex(new RegExp(SENTENCE_ID_PATTERN));

export const transcriptWordSchema = z.strictObject({
  text: z.string().min(1).max(200),
  ...timeRangeShape,
  probability: z.number().min(0).max(1),
});

export const transcriptSegmentSchema = z
  .strictObject({
    id: z.int().nonnegative(),
    ...timeRangeShape,
    text: z.string().max(10_000),
    words: z.array(transcriptWordSchema),
  })
  .refine(hasPositiveDuration, POSITIVE_DURATION_MESSAGE);

// Sentences are the unit the AI refers to; it returns IDs, never invented timestamps.
export const transcriptSentenceSchema = z
  .strictObject({
    id: sentenceIdSchema,
    ...timeRangeShape,
    text: z.string().min(1).max(10_000),
    firstWord: z.int().nonnegative(),
    lastWord: z.int().nonnegative(),
  })
  .refine(hasPositiveDuration, POSITIVE_DURATION_MESSAGE)
  .refine((sentence) => sentence.lastWord >= sentence.firstWord, 'lastWord before firstWord');

export const transcriptSchema = z.strictObject({
  version: z.literal(1),
  model: z.string().min(1).max(200),
  language: z.string().regex(/^[a-z]{2}$/),
  segments: z.array(transcriptSegmentSchema),
  sentences: z.array(transcriptSentenceSchema),
});

export type TranscriptWord = z.infer<typeof transcriptWordSchema>;
export type TranscriptSegment = z.infer<typeof transcriptSegmentSchema>;
export type TranscriptSentence = z.infer<typeof transcriptSentenceSchema>;
export type Transcript = z.infer<typeof transcriptSchema>;
