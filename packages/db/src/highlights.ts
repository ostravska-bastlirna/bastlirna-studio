import {
  captionTrackSchema,
  reelSettingsSchema,
  type RecordingInput,
  type CaptionCue,
  type Highlight,
} from '@studio/contracts';
import type { StudioDatabase } from './connection';
import { isoNow } from './ids';
import {
  getRecording,
  invalidateFrom,
  appendEvent,
  InvalidTransitionError,
  RecordingNotFoundError,
} from './recordings';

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
  segments?: Highlight['segments'];
  captionCues?: CaptionCue[];
  playbackSegments?: { start: number; end: number }[];
  timelineEdited?: boolean;
  previewVersion?: string;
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
  segments_json: string;
  cues_json: string | null;
  playback_segments_json: string;
  timeline_edited: number;
  preview_version: string;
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
                a.id AS preview_artifact_id, h.segments_json, c.cues_json,
                h.playback_segments_json, CASE WHEN e.highlight_id IS NULL THEN 0 ELSE 1 END AS timeline_edited,
                r.revision || ':' || h.updated_at AS preview_version
         FROM highlights h
         JOIN recordings r ON r.id = h.recording_id
         LEFT JOIN reel_timeline_edits e ON e.recording_id = h.recording_id AND e.highlight_id = h.id
         LEFT JOIN reel_captions c ON c.recording_id = h.recording_id AND c.highlight_id = h.id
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
    segments: JSON.parse(row.segments_json) as Highlight['segments'],
    captionCues: row.cues_json ? captionTrackSchema.parse(JSON.parse(row.cues_json)) : [],
    playbackSegments: JSON.parse(row.playback_segments_json) as { start: number; end: number }[],
    timelineEdited: row.timeline_edited === 1,
    previewVersion: row.preview_version,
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

      const qualityChecked = db
        .prepare(
          "SELECT 1 FROM stages WHERE recording_id = ? AND name = 'check' AND status = 'succeeded'",
        )
        .get(recordingId);
      if (recording.status !== 'AWAITING_REVIEW' || qualityChecked) {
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

/** Start a revision from previews, preserving AI decisions and original media. */
export const reviseReels = (
  db: StudioDatabase,
  recordingId: string,
  actor: string,
  settings?: RecordingInput['reelSettings'],
): void =>
  db
    .transaction(() => {
      const recording = getRecording(db, recordingId);
      if (!['AWAITING_REVIEW', 'COMPLETED', 'FAILED'].includes(recording.status)) {
        throw new InvalidTransitionError(recording.status, 'PROCESSING');
      }

      const stage = db
        .prepare(`SELECT status FROM stages WHERE recording_id = ? AND name = 'previews'`)
        .get(recordingId) as { status: string } | undefined;
      if (!stage || !['succeeded', 'failed'].includes(stage.status)) {
        throw new InvalidTransitionError(recording.status, 'PROCESSING');
      }

      const updatedSettings = settings
        ? reelSettingsSchema.parse(settings)
        : recording.input.reelSettings;
      const completed = recording.status === 'COMPLETED';
      if (completed) {
        db.prepare(
          `INSERT INTO reel_revisions (recording_id, reuse_editorial) VALUES (?, ?)
          ON CONFLICT(recording_id) DO UPDATE SET reuse_editorial = excluded.reuse_editorial`,
        ).run(recordingId, settings ? 0 : 1);
      } else if (settings) {
        db.prepare('UPDATE reel_revisions SET reuse_editorial = 0 WHERE recording_id = ?').run(
          recordingId,
        );
      }

      invalidateFrom(
        db,
        recordingId,
        completed ? 'ingest' : settings ? 'ai_editorial' : 'previews',
      );
      db.prepare(
        `UPDATE recordings SET mode = 'review', input_json = ?, revision = revision + 1 WHERE id = ?`,
      ).run(
        JSON.stringify({ ...recording.input, mode: 'review', reelSettings: updatedSettings }),
        recordingId,
      );
      if (settings) {
        db.prepare('DELETE FROM reel_timeline_edits WHERE recording_id = ?').run(recordingId);
        db.prepare('DELETE FROM highlights WHERE recording_id = ?').run(recordingId);
        db.prepare('DELETE FROM reel_captions WHERE recording_id = ?').run(recordingId);
      }

      // Superseded files must not remain advertised as current while they regenerate.
      db.prepare(
        `UPDATE artifacts SET available = 0 WHERE recording_id = ? AND kind IN ('preview', 'reel')`,
      ).run(recordingId);
      appendEvent(db, {
        recordingId,
        stageName: 'previews',
        level: 'info',
        message: `reel revision by ${actor.slice(0, 200)}`,
      });
    })
    .immediate();

export const saveReelCaptions = (
  db: StudioDatabase,
  recordingId: string,
  highlightId: string,
  texts: string[],
  actor: string,
): void =>
  db
    .transaction(() => {
      const row = db
        .prepare(
          `SELECT c.cues_json FROM reel_captions c JOIN highlights h
    ON h.recording_id = c.recording_id AND h.id = c.highlight_id
    WHERE c.recording_id = ? AND c.highlight_id = ?`,
        )
        .get(recordingId, highlightId) as { cues_json: string } | undefined;
      if (!row) {
        throw new HighlightNotFoundError(highlightId);
      }

      const cues = captionTrackSchema.parse(JSON.parse(row.cues_json));
      if (texts.length !== cues.length) {
        throw new Error('Caption count changed; reload the page');
      }

      const updated = captionTrackSchema.parse(cues.map((cue, i) => ({ ...cue, text: texts[i] })));
      reviseReels(db, recordingId, actor);
      db.prepare(
        `UPDATE reel_captions SET cues_json = ?, edited_by = ? WHERE recording_id = ? AND highlight_id = ?`,
      ).run(JSON.stringify(updated), actor.slice(0, 200), recordingId, highlightId);
    })
    .immediate();
