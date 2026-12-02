import { collectMetrics } from '../metrics';
import { createRecording } from '../recordings';
import { finishUpload, registerUpload } from '../uploads';
import { createTestDatabase, validInput } from './helpers';

describe('collectMetrics', () => {
  let ctx: ReturnType<typeof createTestDatabase>;

  beforeEach(() => {
    ctx = createTestDatabase();
  });

  afterEach(() => ctx.dispose());

  it('reports zeros and an unknown worker for an empty database', () => {
    const metrics = collectMetrics(ctx.db);

    expect(metrics.recordings.DRAFT).toBe(0);
    expect(metrics.stages.every((row) => row.count === 0)).toBe(true);
    expect(metrics.artifactBytes).toBe(0);
    expect(metrics.oldestQueuedSeconds).toBe(0);
    expect(metrics.worker.state).toBe('unknown');
  });

  it('counts recordings and uploads without identifying them', () => {
    const recording = createRecording(ctx.db, { input: validInput, createdBy: 'org@example.test' });
    const { objectKey } = registerUpload(ctx.db, {
      metadata: { recordingId: recording.id, role: 'camera', part: 1, filename: 'talk.mp4' },
      sizeBytes: 2048,
      maxBytes: 10_000,
      createdBy: 'org@example.test',
    });

    finishUpload(ctx.db, { objectKey, sizeBytes: 2048, rejection: null });

    const metrics = collectMetrics(ctx.db);
    const text = JSON.stringify(metrics);

    expect(metrics.recordings.UPLOADING + metrics.recordings.DRAFT).toBe(1);
    expect(metrics.uploads.find((row) => row.status === 'uploaded')).toEqual({
      status: 'uploaded',
      count: 1,
      bytes: 2048,
    });
    expect(metrics.uploadRoles.find((row) => row.role === 'camera')?.bytes).toBe(2048);
    expect(text).not.toContain(recording.id);
    expect(text).not.toContain('talk.mp4');
    expect(text).not.toContain(validInput.speakerName);
    expect(text).not.toContain(validInput.talkTitle);
  });
});
