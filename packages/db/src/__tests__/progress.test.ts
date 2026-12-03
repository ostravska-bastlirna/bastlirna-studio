import {
  countStageFailures,
  getRecordingProgress,
  listEventsAfter,
  listRecentEvents,
  listRecordingProgress,
} from '../progress';
import { createRecording, startUpload, submitForProcessing } from '../recordings';
import { createTestDatabase, validInput } from './helpers';

describe('progress views', () => {
  let ctx: ReturnType<typeof createTestDatabase>;

  beforeEach(() => {
    ctx = createTestDatabase();
  });
  afterEach(() => ctx.dispose());

  it('returns stages in order with parsed progress and error codes', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'x' });

    startUpload(ctx.db, id);
    submitForProcessing(ctx.db, id, { pipelineVersion: 't', maxAttempts: 2 });
    ctx.db
      .prepare(
        `UPDATE stages SET progress_json = ?, error_json = ? WHERE recording_id = ? AND name = 'ingest'`,
      )
      .run(
        JSON.stringify({ completed: 1, total: 4, unit: 'items' }),
        JSON.stringify({ code: 'x', message: 'y' }),
        id,
      );

    const view = getRecordingProgress(ctx.db, id);

    expect(view?.talkTitle).toBe(validInput.talkTitle);
    expect(view?.stages[0]).toMatchObject({
      name: 'ingest',
      progress: { completed: 1, total: 4, unit: 'items' },
      errorCode: 'x',
    });
    expect(getRecordingProgress(ctx.db, '0'.repeat(26))).toBeNull();
    expect(listRecordingProgress(ctx.db).map((r) => r.id)).toEqual([id]);
  });

  it('pages events per recording even when IDs interleave with other recordings', () => {
    const first = createRecording(ctx.db, { input: validInput, createdBy: 'x' });
    const second = createRecording(ctx.db, { input: validInput, createdBy: 'x' });
    const insert = ctx.db.prepare(
      `INSERT INTO recording_events (recording_id, level, message, created_at) VALUES (?, 'info', ?, 'now')`,
    );

    for (let n = 0; n < 6; n += 1) {
      insert.run(first.id, `a${n}`);
      insert.run(second.id, `b${n}`);
    }

    expect(listRecentEvents(ctx.db, first.id, 3).map((e) => e.message)).toEqual(['a3', 'a4', 'a5']);
    const after = listRecentEvents(ctx.db, first.id, 6)[2]?.id ?? 0;
    expect(listEventsAfter(ctx.db, first.id, after).map((e) => e.message)).toEqual([
      'a3',
      'a4',
      'a5',
    ]);
    expect(listRecentEvents(ctx.db, '0'.repeat(26))).toEqual([]);
  });

  it('counts final failures of one stage, not retries or other stages', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'x' });
    const insert = ctx.db.prepare(
      `INSERT INTO recording_events (recording_id, stage_name, level, message, created_at)
       VALUES (?, ?, ?, 'm', 'now')`,
    );

    insert.run(id, 'highlights', 'warning'); // retried within the attempt budget
    insert.run(id, 'highlights', 'error');
    insert.run(id, 'transcript', 'error');

    expect(countStageFailures(ctx.db, id, 'highlights')).toBe(1);
    insert.run(id, 'highlights', 'error');
    expect(countStageFailures(ctx.db, id, 'highlights')).toBe(2);
  });
});
