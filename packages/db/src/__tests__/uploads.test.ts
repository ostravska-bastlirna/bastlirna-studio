import { OBJECT_KEY_PATTERN } from '@studio/contracts';

import { createRecording, getRecording, listStages } from '../recordings';
import {
  finishUpload,
  listUploads,
  registerUpload,
  removeUpload,
  submitUploads,
  uploadProblems,
  UploadRejectedError,
  UploadsIncompleteError,
} from '../uploads';
import { createTestDatabase, validInput } from './helpers';

const SUBMIT = { pipelineVersion: '0.1.0', maxAttempts: 2 };
const GB = 1024 ** 3;

describe('uploads', () => {
  let ctx: ReturnType<typeof createTestDatabase>;
  let recordingId: string;

  const register = (role: string, part: number, filename: string, sizeBytes = 1000) =>
    registerUpload(ctx.db, {
      metadata: { recordingId, role, part, filename } as never,
      sizeBytes,
      maxBytes: 20 * GB,
      createdBy: 'org@example.test',
    });

  const upload = (
    role: string,
    part: number,
    filename: string,
    rejection: string | null = null,
  ) => {
    const { objectKey } = register(role, part, filename);

    finishUpload(ctx.db, { objectKey, sizeBytes: 1000, rejection });

    return objectKey;
  };

  beforeEach(() => {
    ctx = createTestDatabase();
    recordingId = createRecording(ctx.db, { input: validInput, createdBy: 'org@example.test' }).id;
  });
  afterEach(() => ctx.dispose());

  it('stores parts under ID-based keys and starts the upload phase', () => {
    const { objectKey } = register('camera', 2, '../../etc/Passwd.MP4');

    expect(objectKey).toMatch(new RegExp(OBJECT_KEY_PATTERN));
    expect(objectKey).toMatch(
      new RegExp(`^recordings/${recordingId}/originals/camera/part-02-[0-9a-z]{26}\\.mp4$`),
    );
    expect(objectKey).not.toContain('passwd');
    expect(getRecording(ctx.db, recordingId).status).toBe('UPLOADING');
    expect(listUploads(ctx.db, recordingId)).toEqual([
      expect.objectContaining({ role: 'camera', part: 2, status: 'uploading' }),
    ]);
  });

  it.each([
    ['screen', 1, 'slides.mp4', 1000, 'role_not_needed'],
    ['camera', 1, 'talk.exe', 1000, 'unsupported_extension'],
    ['microphone', 1, 'mic.mkv', 1000, 'unsupported_extension'],
    ['camera', 1, 'talk.mp4', 0, 'empty_file'],
    ['camera', 1, 'talk.mp4', 21 * GB, 'too_large'],
  ])('rejects %s part %i (%s, %i bytes): %s', (role, part, filename, size, code) => {
    expect(() => register(role, part, filename, size)).toThrow(expect.objectContaining({ code }));
    expect(listUploads(ctx.db, recordingId)).toEqual([]);
  });

  it('replaces an unfinished part but never a finished one', () => {
    const first = register('camera', 1, 'a.mp4');
    const second = register('camera', 1, 'a.mp4');

    expect(second.objectKey).not.toBe(first.objectKey);
    expect(listUploads(ctx.db, recordingId)).toHaveLength(1);
    expect(
      finishUpload(ctx.db, { objectKey: first.objectKey, sizeBytes: 1000, rejection: null }),
    ).toMatchObject({ status: 'removed' });

    finishUpload(ctx.db, { objectKey: second.objectKey, sizeBytes: 1000, rejection: null });
    expect(() => register('camera', 1, 'a.mp4')).toThrow(
      expect.objectContaining({ code: 'part_taken' }),
    );
  });

  it('rejects finished parts whose size or content does not match', () => {
    const { objectKey } = register('camera', 1, 'a.mp4');

    expect(finishUpload(ctx.db, { objectKey, sizeBytes: 999, rejection: null })).toMatchObject({
      status: 'rejected',
      statusReason: 'size_mismatch',
    });

    const other = register('microphone', 1, 'mic.wav');

    expect(
      finishUpload(ctx.db, {
        objectKey: other.objectKey,
        sizeBytes: 1000,
        rejection: 'unrecognized_format',
      }),
    ).toMatchObject({ status: 'rejected', statusReason: 'unrecognized_format' });
  });

  it('lists what blocks processing', () => {
    expect(uploadProblems(ctx.db, recordingId)).toEqual([
      { code: 'missing_role', role: 'camera' },
      { code: 'missing_role', role: 'microphone' },
    ]);

    upload('camera', 1, 'a.mp4');
    upload('camera', 3, 'c.mp4');
    register('microphone', 1, 'mic.wav');

    expect(uploadProblems(ctx.db, recordingId)).toEqual([
      { code: 'missing_part', role: 'camera', part: 2 },
      { code: 'in_progress', role: 'microphone', part: 1 },
    ]);
  });

  it('queues only complete recordings, once', () => {
    upload('camera', 1, 'a.mp4');
    expect(() => submitUploads(ctx.db, recordingId, SUBMIT)).toThrow(UploadsIncompleteError);
    expect(getRecording(ctx.db, recordingId).status).toBe('UPLOADING');

    upload('microphone', 1, 'mic.wav');
    expect(submitUploads(ctx.db, recordingId, SUBMIT)).toMatchObject({
      created: true,
      recording: { status: 'QUEUED' },
    });
    expect(submitUploads(ctx.db, recordingId, SUBMIT).created).toBe(false);
    expect(listStages(ctx.db, recordingId).length).toBeGreaterThan(0);
  });

  it('locks originals after submission', () => {
    const camera = upload('camera', 1, 'a.mp4');

    upload('microphone', 1, 'mic.wav');
    submitUploads(ctx.db, recordingId, SUBMIT);

    expect(() => register('camera', 2, 'b.mp4')).toThrow(UploadRejectedError);
    expect(() => removeUpload(ctx.db, { recordingId, objectKey: camera })).toThrow(
      expect.objectContaining({ code: 'recording_locked' }),
    );
  });

  it('removes a part so it can be uploaded again', () => {
    const camera = upload('camera', 1, 'a.mp4', 'unrecognized_format');

    removeUpload(ctx.db, { recordingId, objectKey: camera });
    expect(listUploads(ctx.db, recordingId)).toEqual([]);
    expect(() => register('camera', 1, 'a.mp4')).not.toThrow();
  });

  it('does not remove parts of another recording', () => {
    const other = createRecording(ctx.db, { input: validInput, createdBy: 'x' }).id;
    const camera = upload('camera', 1, 'a.mp4');

    expect(() => removeUpload(ctx.db, { recordingId: other, objectKey: camera })).toThrow(
      UploadRejectedError,
    );
  });
});
