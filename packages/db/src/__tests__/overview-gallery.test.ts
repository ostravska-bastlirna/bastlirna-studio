import { getStudioOverview } from '../overview';
import { listGallery } from '../gallery';
import { newUlid } from '../ids';
import { createRecording } from '../recordings';
import { createTestDatabase, validInput } from './helpers';

let ctx: ReturnType<typeof createTestDatabase>;
beforeEach(() => {
  ctx = createTestDatabase();
});
afterEach(() => ctx.dispose());

const recording = (status = 'COMPLETED', title = 'Meteostanice') => {
  const { id } = createRecording(ctx.db, {
    input: { ...validInput, talkTitle: title },
    createdBy: 'test',
  });
  ctx.db.prepare('UPDATE recordings SET status = ? WHERE id = ?').run(status, id);
  return id;
};
const artifact = (recordingId: string, kind: string, bytes: number, available = 1) => {
  const id = newUlid();
  ctx.db
    .prepare(
      `INSERT INTO artifacts (id, recording_id, kind, object_key, sha256, size_bytes, content_type, available, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'video/mp4', ?, '2026-12-03T10:00:00Z')`,
    )
    .run(
      id,
      recordingId,
      kind,
      `recordings/${recordingId}/outputs/${id}.mp4`,
      'a'.repeat(64),
      bytes,
      available,
    );
};

test('counts all recordings and current stored media without adding upload rows twice', () => {
  const id = recording();
  for (let i = 0; i < 55; i++) {
    recording('QUEUED');
  }
  recording('AWAITING_REVIEW');
  artifact(id, 'original_camera', 100);
  artifact(id, 'preview', 10);
  artifact(id, 'lecture_video', 50);
  artifact(id, 'reel', 20, 0);
  const summary = getStudioOverview(ctx.db);
  expect(summary.recordings.QUEUED).toBe(55);
  expect(summary.recordings.AWAITING_REVIEW).toBe(1);
  expect(summary.storage).toEqual({
    totalBytes: 160,
    originalBytes: 100,
    previewBytes: 10,
    outputBytes: 50,
    artifactCount: 3,
  });
});

test('gallery includes final available files only from completed recordings', () => {
  const done = recording();
  artifact(done, 'lecture_video', 10);
  artifact(done, 'metadata', 5);
  artifact(done, 'preview', 4);
  artifact(done, 'original_camera', 100);
  artifact(done, 'reel', 20, 0);
  artifact(recording('AWAITING_REVIEW'), 'reel', 20);
  artifact(recording('FAILED'), 'lecture_video', 20);
  recording();
  const gallery = listGallery(ctx.db);
  expect(gallery.total).toBe(1);
  expect(gallery.recordings[0]?.id).toBe(done);
  expect(gallery.recordings[0]?.outputs.map((a) => a.kind)).toEqual(['lecture_video', 'metadata']);
});

test('paginates across older recordings and clamps an out-of-range page', () => {
  for (let i = 0; i < 55; i++) {
    artifact(recording(), 'reel', 10);
  }
  const first = listGallery(ctx.db, { page: 1 });
  const last = listGallery(ctx.db, { page: 999 });
  expect(first.recordings).toHaveLength(6);
  expect(last.page).toBe(10);
  expect(last.recordings).toHaveLength(1);
  expect(last.total).toBe(55);
  expect(last.recordings[0]?.id).not.toBe(first.recordings[0]?.id);
});

test('searches title, speaker and event while treating wildcard characters literally', () => {
  artifact(recording('COMPLETED', '100% funkční'), 'reel', 10);
  artifact(recording('COMPLETED', 'Jiná přednáška'), 'reel', 10);
  expect(listGallery(ctx.db, { query: '%' }).total).toBe(1);
  expect(listGallery(ctx.db, { query: 'Nováková' }).total).toBe(2);
  expect(listGallery(ctx.db, { query: 'Bastlírna' }).total).toBe(2);
  expect(listGallery(ctx.db, { query: "' OR 1=1 --" }).total).toBe(0);
});

test('matches lowercase Czech queries against accented uppercase titles and names', () => {
  const id = recording('COMPLETED', 'Čidlo teploty');
  artifact(id, 'reel', 10);
  ctx.db
    .prepare(
      "UPDATE recordings SET input_json = json_set(input_json, '$.speakerName', 'Šimon') WHERE id = ?",
    )
    .run(id);
  expect(listGallery(ctx.db, { query: 'čidlo' }).total).toBe(1);
  expect(listGallery(ctx.db, { query: 'šimon' }).total).toBe(1);
});
