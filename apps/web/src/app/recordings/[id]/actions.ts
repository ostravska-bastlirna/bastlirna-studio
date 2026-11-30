'use server';

import { revalidatePath } from 'next/cache';

import { approveReview, InvalidTransitionError, requestCancel, retryFailed } from '@studio/db';

import { requireViewer } from '@/lib/auth/viewer';
import { writeDatabase } from '@/lib/data/database';
import { parseRecordingId } from '@/lib/data/recordings';

export type ActionResult = { error: 'invalid_state' | 'not_found' } | null;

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
    if (error instanceof InvalidTransitionError) {
      return { error: 'invalid_state' };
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

export const approveAction = async (recordingId: string) =>
  run(recordingId, (id, actor) => {
    approveReview(writeDatabase(), id, actor);
  });
