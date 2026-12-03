import {
  acceptQualityFindings,
  createRecording,
  InvalidTransitionError,
  listStages,
  startUpload,
  submitForProcessing,
} from '../recordings';
import { createTestDatabase, validInput } from './helpers';

let ctx: ReturnType<typeof createTestDatabase>;
beforeEach(() => {
  ctx = createTestDatabase();
});
afterEach(() => ctx.dispose());

const failedCheck = (code = 'check_failed') => {
  const { id } = createRecording(ctx.db, {
    input: { ...validInput, outputs: ['lecture_video', 'reels', 'subtitles'] },
    createdBy: 'organizer',
  });
  startUpload(ctx.db, id);
  submitForProcessing(ctx.db, id, { pipelineVersion: 'test', maxAttempts: 2 });
  ctx.db
    .prepare(
      "UPDATE stages SET status = 'succeeded', attempt = 2 WHERE recording_id = ? AND ordinal < (SELECT ordinal FROM stages WHERE recording_id = ? AND name = 'check')",
    )
    .run(id, id);
  ctx.db
    .prepare(
      "UPDATE stages SET status = 'failed', attempt = 2, error_json = ? WHERE recording_id = ? AND name = 'check'",
    )
    .run(JSON.stringify({ code, message: 'reels need review: H01' }), id);
  ctx.db.prepare("UPDATE recordings SET status = 'FAILED' WHERE id = ?").run(id);
  return id;
};

test('accepts a legacy quality finding and leaves only metadata and persistence to run', () => {
  const id = failedCheck();
  const result = acceptQualityFindings(ctx.db, id, 'org@example.test');
  expect(result.status).toBe('QUEUED');
  const stages = listStages(ctx.db, id);
  expect(stages.filter((s) => s.status !== 'succeeded').map((s) => s.name)).toEqual([
    'metadata',
    'persist',
  ]);
  expect(stages.find((s) => s.name === 'check')).toMatchObject({ status: 'succeeded', attempt: 2 });
  expect(stages.find((s) => s.name === 'render')).toMatchObject({
    status: 'succeeded',
    attempt: 2,
  });
  expect(
    ctx.db
      .prepare(
        "SELECT level, message FROM recording_events WHERE recording_id = ? AND stage_name = 'check' ORDER BY id DESC LIMIT 1",
      )
      .get(id),
  ).toMatchObject({ level: 'warning', message: expect.stringContaining('org@example.test') });
  expect(() => acceptQualityFindings(ctx.db, id, 'org@example.test')).toThrow(
    InvalidTransitionError,
  );
});

test('cannot accept a technical execution failure instead of a quality finding', () => {
  const id = failedCheck('command_failed');
  expect(() => acceptQualityFindings(ctx.db, id, 'org@example.test')).toThrow(
    InvalidTransitionError,
  );
  expect(listStages(ctx.db, id).find((s) => s.name === 'check')?.status).toBe('failed');
});

test('does not skip a failed earlier stage', () => {
  const id = failedCheck();
  ctx.db
    .prepare("UPDATE stages SET status = 'failed' WHERE recording_id = ? AND name = 'reels'")
    .run(id);
  expect(() => acceptQualityFindings(ctx.db, id, 'org@example.test')).toThrow(
    InvalidTransitionError,
  );
});
