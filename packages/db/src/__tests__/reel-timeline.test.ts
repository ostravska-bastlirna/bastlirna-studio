import {
  cutTimeline,
  saveReelTimeline,
  resetReelTimeline,
  InvalidReelTimelineError,
} from '../reel-timeline';
import {
  createRecording,
  InvalidTransitionError,
  startUpload,
  submitForProcessing,
} from '../recordings';
import { listHighlights } from '../highlights';
import { createTestDatabase, validInput } from './helpers';

const source = [
  { start: 10, end: 20 },
  { start: 100, end: 110 },
];

it('maps reel exclusions over montage jumps and merges overlapping marks', () => {
  expect(
    cutTimeline(source, [
      { start: 8, end: 12 },
      { start: 11, end: 15 },
    ]),
  ).toEqual([
    { start: 10, end: 18 },
    { start: 105, end: 110 },
  ]);
});
it.each(
  [
    [],
    [{ start: 2, end: 2 }],
    [{ start: -1, end: 2 }],
    [{ start: 0, end: 21 }],
    [{ start: 0, end: 20 }],
    [{ start: 0, end: 19.8 }],
    [{ start: Number.NaN, end: 2 }],
  ].map((cuts) => [cuts]),
)('rejects invalid or empty resulting timelines: %j', (cuts) => {
  expect(() => cutTimeline(source, cuts)).toThrow(InvalidReelTimelineError);
});

describe('review timeline revisions', () => {
  let ctx: ReturnType<typeof createTestDatabase>;
  let id: string;
  let version: string;
  beforeEach(() => {
    ctx = createTestDatabase();
    id = createRecording(ctx.db, {
      input: { ...validInput, outputs: ['reels'] },
      createdBy: 'x',
    }).id;
    startUpload(ctx.db, id);
    submitForProcessing(ctx.db, id, { pipelineVersion: 'test', maxAttempts: 2 });
    ctx.db
      .prepare(
        "UPDATE stages SET status = 'succeeded' WHERE recording_id = ? AND name IN ('previews','ai_editorial')",
      )
      .run(id);
    ctx.db.prepare("UPDATE recordings SET status = 'AWAITING_REVIEW' WHERE id = ?").run(id);
    ctx.db
      .prepare(
        `INSERT INTO highlights (recording_id,id,position,slug,title,hook,start,"end",selected,preview_key,updated_at,segments_json,playback_segments_json)
      VALUES (?, 'H01',0,'test','Test','Hook',10,110,1,'preview','now',?,?)`,
      )
      .run(id, JSON.stringify(source), JSON.stringify(source));
    ctx.db
      .prepare(
        `INSERT INTO artifacts (id,recording_id,stage_id,kind,object_key,sha256,size_bytes,content_type,available,created_at)
      SELECT '00000000000000000000000001',? ,id,'preview','preview','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1,'video/mp4',1,'now' FROM stages WHERE recording_id = ? AND name = 'previews'`,
      )
      .run(id, id);
    version = listHighlights(ctx.db, id)[0]?.previewVersion ?? '';
  });
  afterEach(() => ctx.dispose());

  it('stores retained source ranges and queues a revision without changing AI highlights', () => {
    saveReelTimeline(
      ctx.db,
      id,
      'H01',
      '00000000000000000000000001',
      version,
      [{ start: 8, end: 12 }],
      'org@example.test',
    );
    const edit = ctx.db
      .prepare('SELECT segments_json FROM reel_timeline_edits WHERE recording_id = ?')
      .get(id) as { segments_json: string };
    expect(JSON.parse(edit.segments_json)).toEqual([
      { start: 10, end: 18 },
      { start: 102, end: 110 },
    ]);
    expect(listHighlights(ctx.db, id)[0]?.segments).toEqual(source);
    expect(
      ctx.db
        .prepare("SELECT status FROM stages WHERE recording_id = ? AND name = 'previews'")
        .get(id),
    ).toEqual({ status: 'pending' });
    expect(
      ctx.db
        .prepare("SELECT status FROM stages WHERE recording_id = ? AND name = 'ai_editorial'")
        .get(id),
    ).toEqual({ status: 'succeeded' });
    expect(
      ctx.db
        .prepare('SELECT available FROM artifacts WHERE id = ?')
        .get('00000000000000000000000001'),
    ).toEqual({ available: 0 });
  });
  it('rejects a stale preview without saving or starting work', () => {
    expect(() =>
      saveReelTimeline(ctx.db, id, 'H01', 'OLD', version, [{ start: 1, end: 3 }], 'x'),
    ).toThrow(InvalidReelTimelineError);
    expect(ctx.db.prepare('SELECT * FROM reel_timeline_edits').all()).toEqual([]);
    expect(listHighlights(ctx.db, id)[0]?.previewArtifactId).toBe('00000000000000000000000001');
  });
  it('rejects edits while processing and rolls back all changes', () => {
    ctx.db.prepare("UPDATE recordings SET status = 'PROCESSING' WHERE id = ?").run(id);
    expect(() =>
      saveReelTimeline(
        ctx.db,
        id,
        'H01',
        '00000000000000000000000001',
        version,
        [{ start: 1, end: 3 }],
        'x',
      ),
    ).toThrow(InvalidTransitionError);
    expect(ctx.db.prepare('SELECT * FROM reel_timeline_edits').all()).toEqual([]);
  });
  it('rejects a stale version even when the artifact ID is reused', () => {
    ctx.db.prepare('UPDATE recordings SET revision = revision + 1 WHERE id = ?').run(id);
    expect(() =>
      saveReelTimeline(
        ctx.db,
        id,
        'H01',
        '00000000000000000000000001',
        version,
        [{ start: 1, end: 3 }],
        'x',
      ),
    ).toThrow(InvalidReelTimelineError);
    expect(ctx.db.prepare('SELECT * FROM reel_timeline_edits').all()).toEqual([]);
  });
  it('blocks partially published previews after a failed batch', () => {
    ctx.db.prepare("UPDATE recordings SET status = 'FAILED' WHERE id = ?").run(id);
    ctx.db
      .prepare("UPDATE stages SET status = 'failed' WHERE recording_id = ? AND name = 'previews'")
      .run(id);
    expect(() =>
      saveReelTimeline(
        ctx.db,
        id,
        'H01',
        '00000000000000000000000001',
        version,
        [{ start: 1, end: 3 }],
        'x',
      ),
    ).toThrow(InvalidReelTimelineError);
    expect(ctx.db.prepare('SELECT * FROM reel_timeline_edits').all()).toEqual([]);
  });
  it('maps a second edit against the new preview rather than the original', () => {
    saveReelTimeline(
      ctx.db,
      id,
      'H01',
      '00000000000000000000000001',
      version,
      [{ start: 8, end: 12 }],
      'x',
    );
    ctx.db.prepare("UPDATE recordings SET status = 'AWAITING_REVIEW' WHERE id = ?").run(id);
    ctx.db
      .prepare(
        "UPDATE stages SET status = 'succeeded' WHERE recording_id = ? AND name = 'previews'",
      )
      .run(id);
    ctx.db.prepare('UPDATE artifacts SET available = 1 WHERE recording_id = ?').run(id);
    ctx.db.prepare('UPDATE highlights SET playback_segments_json = ? WHERE recording_id = ?').run(
      JSON.stringify([
        { start: 10, end: 18 },
        { start: 102, end: 110 },
      ]),
      id,
    );
    const nextVersion = listHighlights(ctx.db, id)[0]?.previewVersion ?? '';
    saveReelTimeline(
      ctx.db,
      id,
      'H01',
      '00000000000000000000000001',
      nextVersion,
      [{ start: 7, end: 10 }],
      'x',
    );
    const row = ctx.db
      .prepare('SELECT segments_json FROM reel_timeline_edits WHERE recording_id = ?')
      .get(id) as { segments_json: string };
    expect(JSON.parse(row.segments_json)).toEqual([
      { start: 10, end: 17 },
      { start: 104, end: 110 },
    ]);
  });
  it('can restore the original after a previous edit', () => {
    ctx.db
      .prepare(
        `INSERT INTO reel_timeline_edits(recording_id,highlight_id,source_signature,segments_json) VALUES (?,'H01','old','[]')`,
      )
      .run(id);
    resetReelTimeline(ctx.db, id, 'H01', '00000000000000000000000001', version, 'x');
    expect(ctx.db.prepare('SELECT * FROM reel_timeline_edits').all()).toEqual([]);
  });
});
