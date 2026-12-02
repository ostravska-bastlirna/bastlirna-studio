import {
  approveReview,
  createRecording,
  getRecording,
  invalidateFrom,
  InvalidTransitionError,
  listStages,
  requestCancel,
  retryFailed,
  startUpload,
  submitForProcessing,
} from '../recordings';
import { createTestDatabase, validInput } from './helpers';

const SUBMIT = { pipelineVersion: '0.1.0', maxAttempts: 2 };

describe('recording lifecycle', () => {
  let ctx: ReturnType<typeof createTestDatabase>;

  beforeEach(() => {
    ctx = createTestDatabase();
  });
  afterEach(() => ctx.dispose());

  it('creates a validated draft and rejects invalid input', () => {
    const recording = createRecording(ctx.db, { input: validInput, createdBy: 'org@example.test' });

    expect(recording.status).toBe('DRAFT');
    expect(recording.input.talkTitle).toBe(validInput.talkTitle);
    expect(() =>
      createRecording(ctx.db, {
        input: { ...validInput, consentConfirmed: false },
        createdBy: 'x',
      }),
    ).toThrow(expect.objectContaining({ name: 'ZodError' }));
  });

  it('cannot be submitted before uploading starts', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'x' });

    expect(() => submitForProcessing(ctx.db, id, SUBMIT)).toThrow(InvalidTransitionError);
  });

  it('creates the stage plan once and ignores duplicate submissions', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'x' });

    startUpload(ctx.db, id);
    const first = submitForProcessing(ctx.db, id, SUBMIT);
    const second = submitForProcessing(ctx.db, id, SUBMIT);
    const stages = listStages(ctx.db, id);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(first.recording.status).toBe('QUEUED');
    expect(stages.map((stage) => stage.name)).toContain('render');
    expect(stages.every((stage) => stage.status === 'pending' && stage.maxAttempts === 2)).toBe(
      true,
    );
    expect(new Set(stages.map((stage) => stage.ordinal)).size).toBe(stages.length);
  });

  it('cancels pending stages and flags running ones', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'x' });

    startUpload(ctx.db, id);
    submitForProcessing(ctx.db, id, SUBMIT);
    const [first] = listStages(ctx.db, id);

    ctx.db
      .prepare(
        `UPDATE stages SET status = 'running', lease_owner = 'w', lease_expires_at = 'later' WHERE id = ?`,
      )
      .run(first?.id);
    ctx.db.prepare(`UPDATE recordings SET status = 'PROCESSING' WHERE id = ?`).run(id);

    const cancelled = requestCancel(ctx.db, id, 'organizer request');
    const stages = listStages(ctx.db, id);

    expect(cancelled.status).toBe('CANCELLED');
    expect(stages[0]).toMatchObject({ status: 'running', cancelRequested: true });
    expect(stages.slice(1).every((stage) => stage.status === 'cancelled')).toBe(true);
    expect(() => requestCancel(ctx.db, id, 'again')).toThrow(InvalidTransitionError);
  });

  it('retries only failed stages and keeps succeeded ones', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'x' });

    startUpload(ctx.db, id);
    submitForProcessing(ctx.db, id, SUBMIT);
    const [ingest, join] = listStages(ctx.db, id);

    ctx.db
      .prepare(`UPDATE stages SET status = 'succeeded', attempt = 1 WHERE id = ?`)
      .run(ingest?.id);
    ctx.db
      .prepare(
        `UPDATE stages SET status = 'failed', attempt = 2, error_json = '{"code":"x","message":"y"}' WHERE id = ?`,
      )
      .run(join?.id);
    ctx.db.prepare(`UPDATE recordings SET status = 'FAILED' WHERE id = ?`).run(id);

    const retried = retryFailed(ctx.db, id, { extraAttempts: 1 });
    const stages = listStages(ctx.db, id);

    expect(retried.status).toBe('QUEUED');
    expect(stages[0]).toMatchObject({ status: 'succeeded', attempt: 1 });
    expect(stages[1]).toMatchObject({ status: 'pending', attempt: 2, maxAttempts: 3 });
  });

  it('invalidates the given stage and every later finished stage', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'x' });

    startUpload(ctx.db, id);
    submitForProcessing(ctx.db, id, SUBMIT);
    ctx.db
      .prepare(
        `UPDATE stages SET status = 'succeeded', attempt = 1 WHERE recording_id = ? AND name <> 'review' AND ordinal < 11`,
      )
      .run(id);
    ctx.db.prepare(`UPDATE recordings SET status = 'AWAITING_REVIEW' WHERE id = ?`).run(id);

    const recording = invalidateFrom(ctx.db, id, 'transcript');
    const byName = Object.fromEntries(
      listStages(ctx.db, id).map((stage) => [stage.name, stage.status]),
    );

    expect(recording.status).toBe('PROCESSING');
    expect(byName.audio).toBe('succeeded');
    expect(byName.transcript).toBe('pending');
    expect(byName.edit_plan).toBe('pending');
    expect(getRecording(ctx.db, id).revision).toBeGreaterThan(0);
  });

  it('reruns a failed recording from an earlier finished stage', () => {
    const { id } = createRecording(ctx.db, {
      input: { ...validInput, outputs: ['lecture_video', 'reels'] },
      createdBy: 'x',
    });

    startUpload(ctx.db, id);
    submitForProcessing(ctx.db, id, SUBMIT);
    ctx.db
      .prepare(
        `UPDATE stages SET status = 'succeeded', attempt = 1
         WHERE recording_id = ? AND ordinal < (SELECT ordinal FROM stages WHERE recording_id = ? AND name = 'highlights')`,
      )
      .run(id, id);
    // Highlights used up its attempts on the same bad input from ai_editorial.
    ctx.db
      .prepare(
        `UPDATE stages SET status = 'failed', attempt = 2, max_attempts = 2,
           error_json = '{"code":"no_highlights","message":"x"}'
         WHERE recording_id = ? AND name = 'highlights'`,
      )
      .run(id);
    ctx.db.prepare(`UPDATE recordings SET status = 'FAILED' WHERE id = ?`).run(id);

    const recording = invalidateFrom(ctx.db, id, 'ai_editorial');
    const byName = Object.fromEntries(listStages(ctx.db, id).map((stage) => [stage.name, stage]));

    expect(recording.status).toBe('QUEUED');
    expect(byName.transcript).toMatchObject({ status: 'succeeded', attempt: 1 });
    expect(byName.ai_editorial).toMatchObject({ status: 'pending', attempt: 1, maxAttempts: 2 });
    expect(byName.edit_plan).toMatchObject({ status: 'pending' });
    expect(byName.highlights).toMatchObject({ status: 'pending', attempt: 2, maxAttempts: 3 });
  });

  it('continues with the render phase after an organizer approves the review', () => {
    const { id } = createRecording(ctx.db, {
      input: { ...validInput, outputs: ['lecture_video'] },
      createdBy: 'x',
    });

    startUpload(ctx.db, id);
    submitForProcessing(ctx.db, id, SUBMIT);
    expect(() => approveReview(ctx.db, id, 'org@example.test')).toThrow(InvalidTransitionError);

    ctx.db
      .prepare(
        `UPDATE stages SET status = 'succeeded' WHERE recording_id = ? AND name <> 'review'
                AND ordinal < (SELECT ordinal FROM stages WHERE recording_id = ? AND name = 'review')`,
      )
      .run(id, id);
    ctx.db.prepare(`UPDATE recordings SET status = 'AWAITING_REVIEW' WHERE id = ?`).run(id);

    expect(approveReview(ctx.db, id, 'org@example.test').status).toBe('RENDERING');
    expect(listStages(ctx.db, id).find((stage) => stage.name === 'review')?.status).toBe(
      'succeeded',
    );
    expect(() => approveReview(ctx.db, id, 'org@example.test')).toThrow(InvalidTransitionError);
  });
});
