import { RECORDING_STATUSES } from '@studio/contracts';

import {
  deleteRecording,
  createRecording,
  listStages,
  startUpload,
  submitForProcessing,
} from '../recordings';
import { getRecordingProgress, listRecordingProgress } from '../progress';
import { createTestDatabase, validInput } from './helpers';
import { registerUpload } from '../uploads';

describe('delete recording', () => {
  let ctx: ReturnType<typeof createTestDatabase>;
  beforeEach(() => {
    ctx = createTestDatabase();
  });
  afterEach(() => ctx.dispose());

  it.each(RECORDING_STATUSES)(
    'removes a %s recording and all its jobs without affecting another recording',
    (status) => {
      const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'test' });
      const other = createRecording(ctx.db, { input: validInput, createdBy: 'test' });
      startUpload(ctx.db, id);
      submitForProcessing(ctx.db, id, { pipelineVersion: 'test', maxAttempts: 2 });
      ctx.db.prepare('UPDATE recordings SET status = ? WHERE id = ?').run(status, id);
      const first = listStages(ctx.db, id)[0];
      if (!first) {
        throw new Error('Expected queued stage');
      }

      ctx.db
        .prepare(
          "UPDATE stages SET status = 'running', lease_owner = 'worker', lease_expires_at = '2099-01-01T00:00:00.000Z' WHERE id = ?",
        )
        .run(first.id);

      deleteRecording(ctx.db, id);

      expect(getRecordingProgress(ctx.db, id)).toBeNull();
      expect(listStages(ctx.db, id)).toEqual([]);
      expect(
        ctx.db.prepare('SELECT * FROM recording_events WHERE recording_id = ?').all(id),
      ).toEqual([]);
      expect(listRecordingProgress(ctx.db).map((row) => row.id)).toEqual([other.id]);
      expect(
        ctx.db.prepare('SELECT * FROM recording_deletions WHERE recording_id = ?').get(id),
      ).toMatchObject({ cleanup_after: '2099-01-01T00:00:00.000Z' });
      expect(() => deleteRecording(ctx.db, id)).not.toThrow();
    },
  );
  it('cascades to uploads and artifacts and preserves the cleanup request', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'test' });
    const upload = registerUpload(ctx.db, {
      metadata: {
        recordingId: id,
        role: 'camera',
        part: 1,
        filename: 'camera.mp4',
      },
      sizeBytes: 100,
      maxBytes: 1000,
      createdBy: 'test',
    });
    ctx.db
      .prepare(
        `INSERT INTO artifacts (id, recording_id, kind, object_key, sha256, size_bytes, content_type, created_at)
      VALUES (?, ?, 'original_camera', ?, ?, 100, 'video/mp4', ?)`,
      )
      .run(upload.id, id, upload.objectKey, '0'.repeat(64), new Date().toISOString());
    const before = Date.now();
    deleteRecording(ctx.db, id);
    expect(ctx.db.prepare('SELECT * FROM uploads').all()).toEqual([]);
    expect(ctx.db.prepare('SELECT * FROM artifacts').all()).toEqual([]);
    const cleanup = ctx.db
      .prepare('SELECT cleanup_after FROM recording_deletions WHERE recording_id = ?')
      .get(id) as { cleanup_after: string };
    expect(Date.parse(cleanup.cleanup_after)).toBeGreaterThanOrEqual(before + 60 * 60 * 1000);
  });

  it('rolls back the cleanup request if the recording cannot be deleted', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'test' });
    ctx.db.exec(
      "CREATE TRIGGER reject_delete BEFORE DELETE ON recordings BEGIN SELECT RAISE(ABORT, 'delete failed'); END",
    );
    expect(() => deleteRecording(ctx.db, id)).toThrow('delete failed');
    expect(getRecordingProgress(ctx.db, id)).not.toBeNull();
    expect(ctx.db.prepare('SELECT * FROM recording_deletions').all()).toEqual([]);
  });
});
