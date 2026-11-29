import { z } from 'zod';

import type { ArtifactKind } from './artifact';
import { ulidSchema } from './primitives';
import type { ProcessingProfile } from './recording';

/** One source a profile needs. Each role may arrive in several parts (split recordings). */
export const UPLOAD_ROLES = ['camera', 'microphone', 'screen', 'video'] as const;

export const uploadRoleSchema = z.enum(UPLOAD_ROLES);

export type UploadRole = z.infer<typeof uploadRoleSchema>;

// Mirrors REQUIRED_ROLES in workers/media/studio_worker/pipeline/inputs.py.
export const REQUIRED_ROLES: Record<ProcessingProfile, readonly UploadRole[]> = {
  camera_mic: ['camera', 'microphone'],
  camera_mic_screen: ['camera', 'microphone', 'screen'],
  single_video: ['video'],
};

export const ROLE_ARTIFACT_KIND: Record<UploadRole, ArtifactKind> = {
  camera: 'original_camera',
  microphone: 'original_microphone',
  screen: 'original_screen',
  video: 'original_video',
};

/** Container families recognised from the first bytes of a file. */
export const MEDIA_FAMILIES = ['isobmff', 'matroska', 'wav', 'flac', 'mp3'] as const;

export type MediaFamily = (typeof MEDIA_FAMILIES)[number];

const VIDEO_EXTENSIONS = {
  mp4: 'isobmff',
  mov: 'isobmff',
  m4v: 'isobmff',
  mkv: 'matroska',
  webm: 'matroska',
} as const;

/** Allowed file extensions per role and the container family each must contain. */
export const ROLE_EXTENSIONS: Record<UploadRole, Readonly<Record<string, MediaFamily>>> = {
  camera: VIDEO_EXTENSIONS,
  screen: VIDEO_EXTENSIONS,
  video: VIDEO_EXTENSIONS,
  microphone: { wav: 'wav', flac: 'flac', mp3: 'mp3', m4a: 'isobmff', mp4: 'isobmff' },
};

export const MAX_UPLOAD_PARTS = 99;

/**
 * Upload-Metadata the browser sends with a tus creation request. The file name is shown
 * to people only; storage keys never use it.
 */
export const uploadMetadataSchema = z.object({
  recordingId: ulidSchema,
  role: uploadRoleSchema,
  part: z.coerce.number().int().min(1).max(MAX_UPLOAD_PARTS),
  filename: z.string().trim().min(1).max(255),
});

export type UploadMetadata = z.infer<typeof uploadMetadataSchema>;

/** Lowercase extension of a file name, or null when it has none we could store. */
export const fileExtension = (filename: string): string | null => {
  const match = /\.([A-Za-z0-9]{1,5})$/.exec(filename.trim());

  return match?.[1] ? match[1].toLowerCase() : null;
};

const ascii = (bytes: Uint8Array, start: number, length: number) =>
  String.fromCharCode(...bytes.subarray(start, start + length));

const ISOBMFF_BOXES = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip']);

/** Recognises the container from the first bytes (at least 12 are needed). */
export const detectMediaFamily = (head: Uint8Array): MediaFamily | null => {
  if (head.length < 12) {
    return null;
  }

  if (ISOBMFF_BOXES.has(ascii(head, 4, 4))) {
    return 'isobmff';
  }

  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    return 'matroska';
  }

  if (['RIFF', 'RF64', 'BW64'].includes(ascii(head, 0, 4)) && ascii(head, 8, 4) === 'WAVE') {
    return 'wav';
  }

  if (ascii(head, 0, 4) === 'fLaC') {
    return 'flac';
  }

  // ID3v2 tag or an MPEG audio frame sync (11 set bits).
  if (ascii(head, 0, 3) === 'ID3' || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0)) {
    return 'mp3';
  }

  return null;
};
