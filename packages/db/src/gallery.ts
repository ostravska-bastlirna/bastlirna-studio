import { listOutputs } from './artifacts';
import type { StudioDatabase } from './connection';

const PAGE_SIZE = 6;
const searchReady = new WeakSet<StudioDatabase>();
const foldCase = (value: string) => value.normalize('NFC').toLocaleLowerCase('cs');

/** All finalized recordings, independently of the recent dashboard list's limit. */
export const listGallery = (
  db: StudioDatabase,
  options: { page?: number; query?: string } = {},
) => {
  // SQLite's built-in LIKE/lower only fold ASCII; Czech names need Unicode case folding.
  if (!searchReady.has(db)) {
    db.function('studio_lower', { deterministic: true }, (value: unknown) =>
      typeof value === 'string' ? foldCase(value) : '',
    );
    searchReady.add(db);
  }

  const query = (options.query ?? '').trim().slice(0, 200);
  const pattern = `%${foldCase(query).replace(/[\\%_]/g, '\\$&')}%`;
  const where = `r.status = 'COMPLETED' AND EXISTS (
    SELECT 1 FROM artifacts a WHERE a.recording_id = r.id AND a.available = 1
    AND a.kind NOT LIKE 'original_%' AND a.kind <> 'preview'
  ) AND (studio_lower(json_extract(r.input_json, '$.talkTitle')) LIKE ? ESCAPE '\\'
    OR studio_lower(json_extract(r.input_json, '$.speakerName')) LIKE ? ESCAPE '\\'
    OR studio_lower(json_extract(r.input_json, '$.eventName')) LIKE ? ESCAPE '\\')`;
  const { total } = db
    .prepare(`SELECT COUNT(*) AS total FROM recordings r WHERE ${where}`)
    .get(pattern, pattern, pattern) as { total: number };
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(
    pages,
    Math.max(1, Number.isSafeInteger(options.page) ? (options.page ?? 1) : 1),
  );
  const rows = db
    .prepare(
      `SELECT r.id,
    json_extract(r.input_json, '$.talkTitle') AS title,
    json_extract(r.input_json, '$.speakerName') AS speaker,
    json_extract(r.input_json, '$.eventName') AS eventName,
    json_extract(r.input_json, '$.eventDate') AS eventDate
    FROM recordings r WHERE ${where} ORDER BY r.updated_at DESC, r.id DESC LIMIT ? OFFSET ?
  `,
    )
    .all(pattern, pattern, pattern, PAGE_SIZE, (page - 1) * PAGE_SIZE) as {
    id: string;
    title: string;
    speaker: string;
    eventName: string;
    eventDate: string;
  }[];
  return {
    total,
    pages,
    page,
    query,
    recordings: rows.map((row) => ({
      ...row,
      outputs: listOutputs(db, row.id).filter((output) => output.kind !== 'preview'),
    })),
  };
};

export type GalleryView = ReturnType<typeof listGallery>;
