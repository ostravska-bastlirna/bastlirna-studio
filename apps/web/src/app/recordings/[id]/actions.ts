'use server';

import { revalidatePath } from 'next/cache';

import { reelSettingsSchema, reelTimelineRangesSchema, stageNameSchema } from '@studio/contracts';
import { z } from 'zod';
import {
  approveReview,
  acceptQualityFindings,
  deleteRecording,
  getRecording,
  HighlightNotFoundError,
  invalidateFrom,
  InvalidTransitionError,
  listStages,
  NoReelsSelectedError,
  requestCancel,
  retryFailed,
  setHighlightSelected,
  saveReelCaptions,
  reviseReels,
  saveReelTimeline,
  resetReelTimeline,
  InvalidReelTimelineError,
} from '@studio/db';

import { requireViewer } from '@/lib/auth/viewer';
import { writeDatabase } from '@/lib/data/database';
import { parseRecordingId } from '@/lib/data/recordings';

export type ActionResult = {
  error: 'invalid_state' | 'not_found' | 'no_reels_selected' | 'invalid_input';
} | null;

const run = async (
  recordingId: string,
  change: (id: string, actor: string) => void,
): Promise<ActionResult> => {
  const viewer = await requireViewer();
  const id = parseRecordingId(recordingId);

  if (!id) {
    return { error: 'not_found' };
  }

  try {
    change(id, viewer.email);
  } catch (error) {
    if (error instanceof InvalidReelTimelineError) {
      return { error: 'invalid_input' };
    }

    if (error instanceof InvalidTransitionError) {
      return { error: 'invalid_state' };
    }

    if (error instanceof NoReelsSelectedError) {
      return { error: 'no_reels_selected' };
    }

    if (error instanceof HighlightNotFoundError) {
      return { error: 'not_found' };
    }

    throw error;
  }

  revalidatePath(`/recordings/${id}`);

  return null;
};

/** Pending stages stop at once; a running stage is killed on the worker's next heartbeat. */
export const cancelAction = async (recordingId: string) =>
  run(recordingId, (id, actor) => {
    requestCancel(writeDatabase(), id, `cancelled by ${actor}`);
  });

/** Only failed stages run again; finished stages are kept. */
export const retryAction = async (recordingId: string) =>
  run(recordingId, (id) => {
    retryFailed(writeDatabase(), id, { extraAttempts: 1 });
  });

/** Explicit organizer acceptance of a legacy check_failed; never skips execution errors. */
export const acceptQualityAction = async (recordingId: string) =>
  run(recordingId, (id, actor) => {
    acceptQualityFindings(writeDatabase(), id, actor);
  });

const RERUNNABLE = new Set(['succeeded', 'failed']);

/**
 * A failed recording runs again from the chosen finished stage: that stage and every
 * later one are redone, earlier results are kept. Used when a retry alone would read
 * the same bad input again (for example empty highlights from an older ai_editorial).
 */
export const rerunFromAction = async (recordingId: string, stageName: string) => {
  const stage = stageNameSchema.safeParse(stageName);

  if (!stage.success) {
    return { error: 'not_found' as const };
  }

  return run(recordingId, (id) => {
    const db = writeDatabase();

    db.transaction(() => {
      const { status } = getRecording(db, id);
      const target = listStages(db, id).find((row) => row.name === stage.data);

      if (status !== 'FAILED' || !target || !RERUNNABLE.has(target.status)) {
        throw new InvalidTransitionError(status, 'QUEUED');
      }

      invalidateFrom(db, id, stage.data);
    }).immediate();
  });
};

export const approveAction = async (recordingId: string) =>
  run(recordingId, (id, actor) => {
    approveReview(writeDatabase(), id, actor);
  });

const HIGHLIGHT_ID = /^H\d{2,6}$/;

/** Review choice of one reel candidate; the reels stage renders the selected ones. */
export const selectHighlightAction = async (
  recordingId: string,
  highlightId: string,
  selected: boolean,
) =>
  HIGHLIGHT_ID.test(highlightId)
    ? run(recordingId, (id, actor) => {
        setHighlightSelected(writeDatabase(), id, highlightId, selected === true, actor);
      })
    : { error: 'not_found' as const };

export const saveReelCaptionsAction = async (
  recordingId: string,
  highlightId: string,
  texts: unknown,
): Promise<ActionResult> => {
  const parsed = z.array(z.string().trim().max(300)).max(1000).safeParse(texts);
  if (!parsed.success || !HIGHLIGHT_ID.test(highlightId)) {
    return { error: 'invalid_input' };
  }

  return run(recordingId, (id, actor) => {
    saveReelCaptions(writeDatabase(), id, highlightId, parsed.data, actor);
  });
};

export const reviseReelsAction = async (recordingId: string) =>
  run(recordingId, (id, actor) => reviseReels(writeDatabase(), id, actor));

export const saveReelTimelineAction = async (
  recordingId: string,
  highlightId: string,
  previewId: string,
  version: string,
  excluded: unknown,
): Promise<ActionResult> => {
  const parsed = reelTimelineRangesSchema.max(50).safeParse(excluded);
  if (
    !parsed.success ||
    !HIGHLIGHT_ID.test(highlightId) ||
    typeof version !== 'string' ||
    version.length > 100
  ) {
    return { error: 'invalid_input' };
  }

  return run(recordingId, (id, actor) => {
    saveReelTimeline(writeDatabase(), id, highlightId, previewId, version, parsed.data, actor);
  });
};

export const resetReelTimelineAction = async (
  recordingId: string,
  highlightId: string,
  previewId: string,
  version: string,
): Promise<ActionResult> => {
  if (!HIGHLIGHT_ID.test(highlightId) || typeof version !== 'string' || version.length > 100) {
    return { error: 'invalid_input' };
  }

  return run(recordingId, (id, actor) => {
    resetReelTimeline(writeDatabase(), id, highlightId, previewId, version, actor);
  });
};

export const changeReelSettingsAction = async (recordingId: string, settings: unknown) => {
  const parsed = reelSettingsSchema.safeParse(settings);
  if (!parsed.success) {
    return { error: 'invalid_input' as const };
  }

  return run(recordingId, (id, actor) => reviseReels(writeDatabase(), id, actor, parsed.data));
};

/** Removes the recording and jobs immediately; the worker cleans storage asynchronously. */
export const deleteAction = async (recordingId: string): Promise<ActionResult> => {
  await requireViewer();
  const id = parseRecordingId(recordingId);

  if (!id) {
    return { error: 'not_found' };
  }

  deleteRecording(writeDatabase(), id);
  revalidatePath('/');

  return null;
};
