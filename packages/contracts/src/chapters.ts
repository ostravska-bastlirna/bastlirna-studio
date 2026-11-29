import { z } from 'zod';

import { secondsSchema } from './primitives';

// Chapters in main-audio time; render and metadata map them to final-video time.
export const chapterSchema = z.strictObject({
  start: secondsSchema,
  title: z.string().trim().min(1).max(100),
});

export const chapterListSchema = z.strictObject({
  version: z.literal(1),
  chapters: z.array(chapterSchema).max(100),
});

export type Chapter = z.infer<typeof chapterSchema>;
export type ChapterList = z.infer<typeof chapterListSchema>;
