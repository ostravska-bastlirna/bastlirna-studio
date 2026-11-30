import { getArtifact, listOutputs } from '../artifacts';
import { newUlid } from '../ids';
import { createRecording } from '../recordings';
import { createTestDatabase, validInput } from './helpers';

describe('artifacts', () => {
  let ctx: ReturnType<typeof createTestDatabase>;

  beforeEach(() => {
    ctx = createTestDatabase();
  });
  afterEach(() => ctx.dispose());

  const insert = (recordingId: string, kind: string, name: string, available = 1) => {
    const id = newUlid();

    ctx.db
      .prepare(
        `INSERT INTO artifacts (id, recording_id, kind, object_key, sha256, size_bytes, content_type,
           available, created_at) VALUES (?, ?, ?, ?, ?, 10, 'video/mp4', ?, '2026-11-30T10:00:00.000Z')`,
      )
      .run(
        id,
        recordingId,
        kind,
        `recordings/${recordingId}/outputs/x/${name}`,
        'a'.repeat(64),
        available,
      );

    return id;
  };

  it('lists available outputs without originals and scopes lookups to the recording', () => {
    const { id } = createRecording(ctx.db, { input: validInput, createdBy: 'x' });
    const other = createRecording(ctx.db, { input: validInput, createdBy: 'x' }).id;
    const lecture = insert(id, 'lecture_video', 'lecture.mp4');

    insert(id, 'original_camera', 'cam.mp4');
    insert(id, 'reel', 'gone.mp4', 0);

    expect(listOutputs(ctx.db, id).map((item) => item.fileName)).toEqual(['lecture.mp4']);
    expect(getArtifact(ctx.db, id, lecture)?.kind).toBe('lecture_video');
    expect(getArtifact(ctx.db, other, lecture)).toBeNull();
  });
});
