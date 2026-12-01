import type { StudioDatabase } from './connection';
import { isoNow } from './ids';
import { InvalidTransitionError, RecordingNotFoundError } from './recordings';

/** A reel candidate as review shows it (table `highlights`, written by the worker). */
export type HighlightView = {
  id: string;
  slug: string;
  title: string;
  hook: string;
  start: number;
  end: number;
  selected: boolean;
  /** Artifact of the preview clip, playable through the artifact route. */
  previewArtifactId: string | null;
  updatedBy: string | null;
};

type HighlightRow = {
  id: string;
  slug: string;
  title: string;
  hook: string;
  start: number;
  end: number;
  selected: number;
  preview_artifact_id: string | null;
  updated_by: string | null;
};

export class HighlightNotFoundError extends Error {
  constructor(readonly highlightId: string) {
    super(`Highlight ${highlightId} not found`);
    this.name = 'HighlightNotFoundError';
  }
}

export const listHighlights = (db: StudioDatabase, recordingId: string): HighlightView[] =>
  (
    db
      .prepare(
        `SELECT h.id, h.slug, h.title, h.hook, h.start, h."end", h.selected, h.updated_by,
                a.id AS preview_artifact_id
         FROM highlights h
         LEFT JOIN artifacts a
           ON a.object_key = h.preview_key AND a.recording_id = h.recording_id AND a.available = 1
         WHERE h.recording_id = ? ORDER BY h.position`,
      )
      .all(recordingId) as HighlightRow[]
  ).map((row) => ({
    id: row.id,
    slug: row.slug,
    title: row.title,
    hook: row.hook,
    start: row.start,
    end: row.end,
    selected: row.selected === 1,
    previewArtifactId: row.preview_artifact_id,
    updatedBy: row.updated_by,
  }));

/** Organizer choice in review; only while the recording awaits review. */
export const setHighlightSelected = (
  db: StudioDatabase,
  recordingId: string,
  highlightId: string,
  selected: boolean,
  actor: string,
): void =>
  db
    .transaction(() => {
      const recording = db
        .prepare('SELECT status FROM recordings WHERE id = ?')
        .get(recordingId) as { status: string } | undefined;

      if (!recording) {
        throw new RecordingNotFoundError(recordingId);
      }

      if (recording.status !== 'AWAITING_REVIEW') {
        throw new InvalidTransitionError(
          recording.status as InvalidTransitionError['from'],
          'AWAITING_REVIEW',
        );
      }

      const result = db
        .prepare(
          `UPDATE highlights SET selected = ?, updated_by = ?, updated_at = ?
           WHERE recording_id = ? AND id = ?`,
        )
        .run(selected ? 1 : 0, actor.slice(0, 200), isoNow(), recordingId, highlightId);

      if (result.changes === 0) {
        throw new HighlightNotFoundError(highlightId);
      }
    })
    .immediate();
