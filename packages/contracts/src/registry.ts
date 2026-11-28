import type { z } from 'zod';

import { artifactSchema } from './artifact';
import { chapterListSchema } from './chapters';
import { editDecisionListSchema } from './edit-decision';
import { highlightListSchema } from './highlight';
import { recordingInputSchema, recordingSchema } from './recording';
import { stageSchema } from './stage';
import { transcriptSchema } from './transcript';
import { youtubeMetadataSchema } from './youtube';

// Schemas exported to JSON Schema and generated into Python models.
// Keys become file names (`schemas/<key>.json`) and Python module names.
export const CONTRACT_SCHEMAS = {
  recording_input: recordingInputSchema,
  recording: recordingSchema,
  stage: stageSchema,
  artifact: artifactSchema,
  transcript: transcriptSchema,
  edit_decisions: editDecisionListSchema,
  highlights: highlightListSchema,
  chapters: chapterListSchema,
  youtube: youtubeMetadataSchema,
} as const satisfies Record<string, z.ZodType>;

export type ContractName = keyof typeof CONTRACT_SCHEMAS;
