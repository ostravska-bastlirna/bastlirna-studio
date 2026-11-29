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

export const STORAGE_AREAS = ['originals', 'intermediate', 'previews', 'outputs'] as const;

export type StorageArea = (typeof STORAGE_AREAS)[number];

// One path segment: lowercase, cannot start with a dot, so empty, `.` and `..` are impossible.
export const OBJECT_KEY_SEGMENT_PATTERN = '[a-z0-9_-][a-z0-9._-]{0,127}';

// recordings/{id}/{area}/<segments>. User file names never become keys.
export const OBJECT_KEY_PATTERN = `^recordings/${ULID_PATTERN}/(${STORAGE_AREAS.join('|')})(/${OBJECT_KEY_SEGMENT_PATTERN})+$`;

export const OBJECT_KEY_MAX_LENGTH = 512;

export const objectKeySchema = z
  .string()
  .max(OBJECT_KEY_MAX_LENGTH)
  .regex(new RegExp(OBJECT_KEY_PATTERN), 'Invalid object key');

type ObjectKeyInput = {
  recordingId: string;
  area: StorageArea;
  segments: readonly string[];
};

// Builds and validates a storage key; throws on anything that would not match the schema.
export const objectKeyFor = ({ recordingId, area, segments }: ObjectKeyInput): string =>
  objectKeySchema.parse(['recordings', recordingId, area, ...segments].join('/'));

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
