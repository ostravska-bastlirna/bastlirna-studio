import { reelTimelineRangesSchema } from '@studio/contracts';
import type { StudioDatabase } from './connection';
import { listHighlights, reviseReels, HighlightNotFoundError } from './highlights';

export type ReelSourceRange = { start: number; end: number };
const ranges = reelTimelineRangesSchema;
const frame = 1 / 30;

export class InvalidReelTimelineError extends Error {
  constructor() {
    super('Invalid reel timeline or stale preview');
    this.name = 'InvalidReelTimelineError';
  }
}

/** Stable across JavaScript and Python; independent of JSON integer/float spelling. */
export const reelSourceSignature = (source: ReelSourceRange[]): string =>
  source.map((part) => `${part.start.toFixed(6)}:${part.end.toFixed(6)}`).join('|');

/** Map exclusions on the watched reel to retained source ranges across hard cuts. */
export const cutTimeline = (source: ReelSourceRange[], excluded: unknown): ReelSourceRange[] => {
  const parsed = ranges.max(50).safeParse(excluded);
  if (!parsed.success || !ranges.safeParse(source).success) {
    throw new InvalidReelTimelineError();
  }

  const total = source.reduce((sum, part) => sum + part.end - part.start, 0);
  if (parsed.data.some((part) => part.end > total + 1e-6)) {
    throw new InvalidReelTimelineError();
  }

  const cuts = parsed.data
    .map((part) => ({
      start: Math.round(part.start * 30) / 30,
      end: Math.min(total, Math.round(part.end * 30) / 30),
    }))
    .sort((a, b) => a.start - b.start);
  if (cuts.some((part) => part.end <= part.start)) {
    throw new InvalidReelTimelineError();
  }

  const retained: ReelSourceRange[] = [];
  let offset = 0;
  for (const part of source) {
    const length = part.end - part.start;
    let cursor = 0;
    for (const cut of cuts) {
      const from = Math.max(0, cut.start - offset);
      const until = Math.min(length, cut.end - offset);
      if (until <= cursor || from >= length) {
        continue;
      }

      if (from - cursor >= frame - 1e-6) {
        retained.push({ start: part.start + cursor, end: part.start + from });
      }

      cursor = Math.max(cursor, until);
    }
    if (length - cursor >= frame - 1e-6) {
      retained.push({ start: part.start + cursor, end: part.end });
    }

    offset += length;
  }
  if (retained.length > 100 || retained.reduce((sum, p) => sum + p.end - p.start, 0) < 0.5) {
    throw new InvalidReelTimelineError();
  }

  return retained;
};

const currentPreview = (
  db: StudioDatabase,
  recordingId: string,
  highlightId: string,
  previewId: string,
  version: string,
) => {
  const highlight = listHighlights(db, recordingId).find((item) => item.id === highlightId);
  if (!highlight) {
    throw new HighlightNotFoundError(highlightId);
  }

  const previewStage = db
    .prepare("SELECT status FROM stages WHERE recording_id = ? AND name = 'previews'")
    .get(recordingId) as { status: string } | undefined;
  if (previewStage?.status !== 'succeeded') {
    throw new InvalidReelTimelineError();
  }

  if (
    highlight.previewArtifactId !== previewId ||
    !previewId ||
    highlight.previewVersion !== version
  ) {
    throw new InvalidReelTimelineError();
  }

  return highlight;
};

export const saveReelTimeline = (
  db: StudioDatabase,
  recordingId: string,
  highlightId: string,
  previewId: string,
  version: string,
  excluded: unknown,
  actor: string,
): void =>
  db
    .transaction(() => {
      const highlight = currentPreview(db, recordingId, highlightId, previewId, version);
      const original = highlight.segments?.length
        ? highlight.segments
        : [{ start: highlight.start, end: highlight.end }];
      const source = highlight.playbackSegments?.length ? highlight.playbackSegments : original;
      const retained = cutTimeline(source, excluded);
      // Queue validation runs before any write; the enclosing transaction keeps it atomic.
      reviseReels(db, recordingId, actor);
      db.prepare(
        `INSERT INTO reel_timeline_edits(recording_id,highlight_id,source_signature,segments_json)
    VALUES (?,?,?,?) ON CONFLICT(recording_id,highlight_id) DO UPDATE SET
    source_signature=excluded.source_signature,segments_json=excluded.segments_json`,
      ).run(recordingId, highlightId, reelSourceSignature(original), JSON.stringify(retained));
      db.prepare('DELETE FROM reel_captions WHERE recording_id = ? AND highlight_id = ?').run(
        recordingId,
        highlightId,
      );
    })
    .immediate();

export const resetReelTimeline = (
  db: StudioDatabase,
  recordingId: string,
  highlightId: string,
  previewId: string,
  version: string,
  actor: string,
): void =>
  db
    .transaction(() => {
      currentPreview(db, recordingId, highlightId, previewId, version);
      reviseReels(db, recordingId, actor);
      db.prepare('DELETE FROM reel_timeline_edits WHERE recording_id = ? AND highlight_id = ?').run(
        recordingId,
        highlightId,
      );
      db.prepare('DELETE FROM reel_captions WHERE recording_id = ? AND highlight_id = ?').run(
        recordingId,
        highlightId,
      );
    })
    .immediate();
