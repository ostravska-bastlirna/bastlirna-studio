import { z } from 'zod';

import { isoDateTimeSchema, ulidSchema } from './primitives';
import { recordingStatusSchema } from './recording-status';

export const PROCESSING_PROFILES = ['camera_mic', 'camera_mic_screen', 'single_video'] as const;
export const PROCESSING_MODES = ['review', 'automatic'] as const;
export const REQUESTED_OUTPUTS = [
  'lecture_video',
  'reels',
  'transcript',
  'subtitles',
  'youtube_metadata',
  'thumbnails',
  'social_copy',
  'article',
] as const;

export const processingProfileSchema = z.enum(PROCESSING_PROFILES);
export const processingModeSchema = z.enum(PROCESSING_MODES);
export const REEL_MODES = ['montage', 'sections'] as const;
export const reelSettingsSchema = z.strictObject({
  mode: z.enum(REEL_MODES),
  count: z.number().int().min(1).max(10),
  durationSeconds: z.number().int().min(5).max(180).optional(),
});
export const requestedOutputSchema = z.enum(REQUESTED_OUTPUTS);

const trimmedText = (max: number) => z.string().trim().min(1).max(max);

export const recordingInputSchema = z.strictObject({
  eventName: trimmedText(200),
  eventDate: z.iso.date(),
  talkTitle: trimmedText(300),
  speakerName: trimmedText(200),
  talkDescription: z.string().trim().max(5000).optional(),
  language: z.string().regex(/^[a-z]{2}$/, 'Expected an ISO 639-1 code'),
  vocabulary: z.array(trimmedText(100)).max(200),
  editorialInstructions: z.string().trim().max(5000).optional(),
  consentConfirmed: z.literal(true),
  profile: processingProfileSchema,
  mode: processingModeSchema,
  // Absent on legacy recordings: retain their standalone sections and server count.
  reelSettings: reelSettingsSchema.optional(),
  outputs: z
    .array(requestedOutputSchema)
    .min(1)
    .refine((items) => new Set(items).size === items.length, 'Outputs must be unique'),
});

export const recordingSchema = recordingInputSchema.extend({
  id: ulidSchema,
  status: recordingStatusSchema,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});

export type ProcessingProfile = z.infer<typeof processingProfileSchema>;
export type ProcessingMode = z.infer<typeof processingModeSchema>;
export type RequestedOutput = z.infer<typeof requestedOutputSchema>;
export type RecordingInput = z.infer<typeof recordingInputSchema>;
export type Recording = z.infer<typeof recordingSchema>;
