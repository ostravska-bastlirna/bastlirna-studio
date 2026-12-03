import {
  HighlightNotFoundError,
  listHighlights,
  setHighlightSelected,
  saveReelCaptions,
  reviseReels,
} from '../highlights';
import {
  approveReview,
  createRecording,
  InvalidTransitionError,
  NoReelsSelectedError,
  startUpload,
  submitForProcessing,
} from '../recordings';
import { createTestDatabase, validInput } from './helpers';

const SUBMIT = { pipelineVersion: '0.1.0', maxAttempts: 2 };

describe('reel candidates in review', () => {
  let ctx: ReturnType<typeof createTestDatabase>;

  beforeEach(() => {
    ctx = createTestDatabase();
  });
  afterEach(() => ctx.dispose());

  const awaitingReview = (): string => {
    const { id } = createRecording(ctx.db, {
      input: { ...validInput, outputs: ['lecture_video', 'reels'] },
      createdBy: 'x',
    });

    startUpload(ctx.db, id);
    submitForProcessing(ctx.db, id, SUBMIT);
    ctx.db
      .prepare(
        `UPDATE stages SET status = 'succeeded' WHERE recording_id = ?
           AND ordinal < (SELECT ordinal FROM stages WHERE recording_id = ? AND name = 'review')`,
      )
      .run(id, id);
    ctx.db.prepare(`UPDATE recordings SET status = 'AWAITING_REVIEW' WHERE id = ?`).run(id);

    return id;
  };

  const addCandidate = (recordingId: string, id: string, position: number, selected: boolean) =>
    ctx.db
      .prepare(
        `INSERT INTO highlights (recording_id, id, position, slug, title, hook, start, "end",
           selected, preview_key, updated_by, updated_at)
         VALUES (?, ?, ?, ?, 'Titulek', 'Hook', ?, ?, ?, ?, NULL, '2026-12-01T10:00:00.000Z')`,
      )
      .run(
        recordingId,
        id,
        position,
        `pasaz-${position}`,
        position * 60,
        position * 60 + 40,
        selected ? 1 : 0,
        `recordings/${recordingId}/previews/reels/${id.toLowerCase()}.mp4`,
      );

  it('lists candidates in order and records who changed the selection', () => {
    const id = awaitingReview();

    addCandidate(id, 'H02', 1, false);
    addCandidate(id, 'H01', 0, true);
    setHighlightSelected(ctx.db, id, 'H02', true, 'org@example.test');

    expect(listHighlights(ctx.db, id)).toEqual([
      expect.objectContaining({ id: 'H01', selected: true, updatedBy: null, start: 0, end: 40 }),
      expect.objectContaining({ id: 'H02', selected: true, updatedBy: 'org@example.test' }),
    ]);
    expect(() => setHighlightSelected(ctx.db, id, 'H09', true, 'x')).toThrow(
      HighlightNotFoundError,
    );
  });

  it('keeps rendered selections fixed during quality review', () => {
    const id = awaitingReview();
    addCandidate(id, 'H01', 0, true);
    ctx.db
      .prepare("UPDATE stages SET status = 'succeeded' WHERE recording_id = ? AND name = 'check'")
      .run(id);
    expect(() => setHighlightSelected(ctx.db, id, 'H01', false, 'x')).toThrow(
      InvalidTransitionError,
    );
  });

  it('keeps the selection fixed outside review', () => {
    const id = awaitingReview();

    addCandidate(id, 'H01', 0, true);
    approveReview(ctx.db, id, 'org@example.test');

    expect(() => setHighlightSelected(ctx.db, id, 'H01', false, 'x')).toThrow(
      InvalidTransitionError,
    );
  });

  it('saves corrected text with immutable timing and reruns previews without rerunning AI', () => {
    const id = awaitingReview();
    addCandidate(id, 'H01', 0, true);
    ctx.db
      .prepare(
        `INSERT INTO reel_captions (recording_id, highlight_id, signature, cues_json)
      VALUES (?, 'H01', 'cut', ?)`,
      )
      .run(id, JSON.stringify([{ start: 0, end: 2, text: 'Chiba.' }]));
    saveReelCaptions(ctx.db, id, 'H01', ['Opraveno.'], 'org@example.test');
    expect(listHighlights(ctx.db, id)[0]?.captionCues).toEqual([
      { start: 0, end: 2, text: 'Opraveno.' },
    ]);
    expect(
      ctx.db
        .prepare(`SELECT status FROM stages WHERE recording_id = ? AND name = 'previews'`)
        .get(id),
    ).toEqual({ status: 'pending' });
    expect(
      ctx.db
        .prepare(`SELECT status FROM stages WHERE recording_id = ? AND name = 'ai_editorial'`)
        .get(id),
    ).toEqual({ status: 'succeeded' });
    expect(() => saveReelCaptions(ctx.db, id, 'H01', ['Again'], 'x')).toThrow(
      InvalidTransitionError,
    );
  });

  it('reopens completed reels and forces human review even for an automatic recording', () => {
    const id = awaitingReview();
    addCandidate(id, 'H01', 0, true);
    ctx.db
      .prepare(`UPDATE recordings SET status = 'COMPLETED', mode = 'automatic' WHERE id = ?`)
      .run(id);
    reviseReels(ctx.db, id, 'org@example.test');
    expect(ctx.db.prepare('SELECT status, mode FROM recordings WHERE id = ?').get(id)).toEqual({
      status: 'PROCESSING',
      mode: 'review',
    });
    expect(listHighlights(ctx.db, id)[0]?.selected).toBe(true);
    expect(
      ctx.db
        .prepare(`SELECT status FROM stages WHERE recording_id = ? AND name = 'ingest'`)
        .get(id),
    ).toEqual({ status: 'pending' });
    expect(
      ctx.db.prepare('SELECT reuse_editorial FROM reel_revisions WHERE recording_id = ?').get(id),
    ).toEqual({ reuse_editorial: 1 });
  });

  it('changes an existing completed recording to montage without retaining captions from the old cuts', () => {
    const id = awaitingReview();
    addCandidate(id, 'H01', 0, true);
    ctx.db.prepare(`UPDATE recordings SET status = 'COMPLETED' WHERE id = ?`).run(id);
    reviseReels(ctx.db, id, 'org@example.test', { mode: 'montage', count: 1 });
    expect(listHighlights(ctx.db, id)).toEqual([]);
    expect(
      ctx.db.prepare('SELECT reuse_editorial FROM reel_revisions WHERE recording_id = ?').get(id),
    ).toEqual({ reuse_editorial: 0 });
    expect(
      JSON.parse(
        (
          ctx.db.prepare('SELECT input_json FROM recordings WHERE id = ?').get(id) as {
            input_json: string;
          }
        ).input_json,
      ).reelSettings,
    ).toEqual({ mode: 'montage', count: 1 });
  });

  it('refuses approval while reels are requested and nothing is selected', () => {
    const id = awaitingReview();

    addCandidate(id, 'H01', 0, false);

    expect(() => approveReview(ctx.db, id, 'org@example.test')).toThrow(NoReelsSelectedError);

    setHighlightSelected(ctx.db, id, 'H01', true, 'org@example.test');

    expect(approveReview(ctx.db, id, 'org@example.test').status).toBe('RENDERING');
  });
});
