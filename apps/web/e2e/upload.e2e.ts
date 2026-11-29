// Resumable upload end to end: web app (/files proxy and hooks) → tusd → RustFS → SQLite.
// Needs a running web app with uploads configured; skips when they are not. Settings:
//   E2E_BASE_URL       web app (default http://localhost:3200), with STUDIO_DEV_USER_EMAIL
//   E2E_DATABASE_PATH  the SQLite file that web app uses
import { randomBytes } from 'node:crypto';

import { Upload } from 'tus-js-client';

import {
  createRecording,
  getRecording,
  listUploads,
  openDatabase,
  removeUpload,
  submitUploads,
  type StudioDatabase,
  UploadsIncompleteError,
} from '@studio/db';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3200';
const DATABASE = process.env.E2E_DATABASE_PATH;
const MB = 1024 * 1024;
const SUBMIT = { pipelineVersion: 'e2e', maxAttempts: 1 };

const input = {
  eventName: 'Bastlírna E2E',
  eventDate: '2026-12-16',
  talkTitle: 'Upload E2E',
  speakerName: 'Test',
  language: 'cs',
  vocabulary: [],
  consentConfirmed: true,
  profile: 'camera_mic',
  mode: 'review',
  outputs: ['transcript'],
};

/** Random payload behind a real container signature, so only the head is checked. */
const media = (kind: 'mp4' | 'wav' | 'pdf', size: number) => {
  const body = randomBytes(size);
  const head =
    kind === 'mp4'
      ? Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom')])
      : kind === 'wav'
        ? Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])
        : Buffer.from('%PDF-1.7\n%abc');

  head.copy(body);

  return body;
};

type Sent = { url: string | null; bytes: number };

const send = (
  file: Buffer,
  metadata: Record<string, string>,
  options: { uploadUrl?: string; abortAfter?: number } = {},
) =>
  new Promise<Sent>((resolve, reject) => {
    let sent = 0;
    const upload: Upload = new Upload(file, {
      endpoint: `${BASE}/files/`,
      uploadUrl: options.uploadUrl ?? null,
      chunkSize: 2 * MB,
      retryDelays: [],
      metadata,
      onProgress: (bytes) => {
        sent = bytes;

        if (options.abortAfter && bytes >= options.abortAfter) {
          void upload.abort().then(() => resolve({ url: upload.url, bytes: sent }));
        }
      },
      onSuccess: () => resolve({ url: upload.url, bytes: sent }),
      onError: reject,
    });

    upload.start();
  });

const offsetOf = async (url: string) => {
  const response = await fetch(new URL(url, BASE), {
    method: 'HEAD',
    headers: { 'Tus-Resumable': '1.0.0' },
  });

  return Number(response.headers.get('upload-offset'));
};

const waitFor = async (check: () => boolean, timeoutMs = 20_000) => {
  const until = Date.now() + timeoutMs;

  while (!check()) {
    if (Date.now() > until) {
      throw new Error('timed out');
    }

    await new Promise((resolve) => setTimeout(resolve, 250));
  }
};

const available = async () => {
  if (!DATABASE) {
    return false;
  }

  try {
    const response = await fetch(`${BASE}/files/`, { method: 'OPTIONS' });

    return response.status !== 503 && response.status !== 401;
  } catch {
    return false;
  }
};

describe('resumable upload', () => {
  let db: StudioDatabase;
  let ready = false;

  beforeAll(async () => {
    ready = await available();

    if (ready && DATABASE) {
      db = openDatabase(DATABASE);
    } else {
      console.warn('upload E2E skipped: set E2E_DATABASE_PATH and run a web app with uploads');
    }
  });
  afterAll(() => db?.close());

  it('resumes after an interruption, validates content and queues once', async () => {
    if (!ready) {
      return;
    }

    const recordingId = createRecording(db, { input, createdBy: 'e2e@example.test' }).id;
    const meta = (role: string, part: number, filename: string) => ({
      recordingId,
      role,
      part: String(part),
      filename,
      filetype: 'application/octet-stream',
    });
    const parts = () => listUploads(db, recordingId);

    // Interrupt the camera upload after the first chunks, then resume from the server offset.
    const camera = media('mp4', 9 * MB);
    const first = await send(camera, meta('camera', 1, 'GH010001.MP4'), { abortAfter: 4 * MB });

    expect(first.url).toMatch(/^\/files\/recordings\//);
    const offset = await offsetOf(first.url ?? '');

    expect(offset).toBeGreaterThan(0);
    expect(offset).toBeLessThan(camera.length);
    expect(getRecording(db, recordingId).status).toBe('UPLOADING');
    expect(() => submitUploads(db, recordingId, SUBMIT)).toThrow(UploadsIncompleteError);

    await send(camera, meta('camera', 1, 'GH010001.MP4'), { uploadUrl: first.url ?? '' });
    expect(await offsetOf(first.url ?? '')).toBe(camera.length);

    // A file that is not media is rejected after upload and blocks processing.
    await send(media('pdf', MB), meta('camera', 2, 'notes.mp4'));
    await send(media('wav', 3 * MB), meta('microphone', 1, 'mic.wav'));
    await waitFor(() => parts().every((part) => part.status !== 'uploading'));

    expect(parts()).toEqual([
      expect.objectContaining({
        role: 'camera',
        part: 1,
        status: 'uploaded',
        sizeBytes: camera.length,
      }),
      expect.objectContaining({
        role: 'camera',
        part: 2,
        status: 'rejected',
        statusReason: 'unrecognized_format',
      }),
      expect.objectContaining({ role: 'microphone', part: 1, status: 'uploaded' }),
    ]);
    expect(() => submitUploads(db, recordingId, SUBMIT)).toThrow(UploadsIncompleteError);

    const rejected = parts().find((part) => part.status === 'rejected');

    removeUpload(db, { recordingId, uploadId: rejected?.id ?? '' });

    expect(submitUploads(db, recordingId, SUBMIT)).toMatchObject({
      created: true,
      recording: { status: 'QUEUED' },
    });
    expect(submitUploads(db, recordingId, SUBMIT).created).toBe(false);

    // Originals are locked once queued.
    await expect(send(media('mp4', MB), meta('camera', 3, 'late.mp4'))).rejects.toThrow(/409/);
  });

  it('refuses uploads that do not belong to an open recording', async () => {
    if (!ready) {
      return;
    }

    await expect(
      send(media('mp4', MB), {
        recordingId: '01JD4M3K8Q2W5X7Y9Z0ABCDEFG',
        role: 'camera',
        part: '1',
        filename: 'x.mp4',
      }),
    ).rejects.toThrow(/404/);
  });
});
