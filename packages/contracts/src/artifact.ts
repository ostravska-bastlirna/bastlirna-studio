import { z } from 'zod';

import { isoDateTimeSchema, sha256Schema, ULID_PATTERN, ulidSchema } from './primitives';

export const ARTIFACT_KINDS = [
  'original_camera',
  'original_microphone',
  'original_screen',
  'original_video',
  'original_asset',
  'speaker_photo',
  'proxy',
  'audio_clean',
  'transcript',
  'subtitles_srt',
  'subtitles_vtt',
  'edit_decisions',
  'highlights',
  'preview',
  'lecture_video',
  'reel',
  'thumbnail',
  'metadata',
  'fcpxml',
  'log',
] as const;

export const artifactKindSchema = z.enum(ARTIFACT_KINDS);

// recordings/{id}/{area}/<lowercase segments>. A segment cannot start with a dot,
// so empty, `.` and `..` segments are impossible.
export const OBJECT_KEY_PATTERN = `^recordings/${ULID_PATTERN}/(originals|intermediate|previews|outputs)(/[a-z0-9_-][a-z0-9._-]{0,127})+$`;

export const objectKeySchema = z
  .string()
  .max(512)
  .regex(new RegExp(OBJECT_KEY_PATTERN), 'Invalid object key');

export const artifactSchema = z.strictObject({
  id: ulidSchema,
  recordingId: ulidSchema,
  kind: artifactKindSchema,
  objectKey: objectKeySchema,
  sha256: sha256Schema,
  sizeBytes: z.int().nonnegative(),
  contentType: z.string().regex(/^[a-z]+\/[a-z0-9.+-]+$/),
  available: z.boolean(),
  createdAt: isoDateTimeSchema,
});

export type ArtifactKind = z.infer<typeof artifactKindSchema>;
export type Artifact = z.infer<typeof artifactSchema>;
