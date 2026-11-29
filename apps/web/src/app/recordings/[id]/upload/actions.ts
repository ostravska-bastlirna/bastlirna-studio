'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  removeUpload,
  submitUploads,
  type UploadProblem,
  UploadRejectedError,
  UploadsIncompleteError,
} from '@studio/db';

import { env } from '@/env';
import { requireViewer } from '@/lib/auth/viewer';
import { writeDatabase } from '@/lib/data/database';
import { parseRecordingId } from '@/lib/data/recordings';

const MAX_ATTEMPTS = 3;

export type SubmitState = { problems: UploadProblem[] } | { error: string } | null;

export const submitUploadsAction = async (recordingId: string): Promise<SubmitState> => {
  await requireViewer();
  const id = parseRecordingId(recordingId);

  if (!id) {
    return { error: 'recording_not_found' };
  }

  try {
    submitUploads(writeDatabase(), id, {
      pipelineVersion: env.PIPELINE_VERSION,
      maxAttempts: MAX_ATTEMPTS,
    });
  } catch (error) {
    if (error instanceof UploadsIncompleteError) {
      return { problems: error.problems };
    }

    throw error;
  }

  redirect(`/recordings/${id}`);
};

export const removeUploadAction = async (
  recordingId: string,
  uploadId: string,
): Promise<{ error: string } | null> => {
  await requireViewer();
  const id = parseRecordingId(recordingId);
  const upload = parseRecordingId(uploadId);

  if (!id || !upload) {
    return { error: 'recording_not_found' };
  }

  try {
    // The stored object stays until retention cleanup removes unreferenced originals.
    removeUpload(writeDatabase(), { recordingId: id, uploadId: upload });
  } catch (error) {
    if (error instanceof UploadRejectedError) {
      return { error: error.code };
    }

    throw error;
  }

  revalidatePath(`/recordings/${id}/upload`);

  return null;
};
