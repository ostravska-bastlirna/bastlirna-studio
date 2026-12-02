import { notFound, redirect } from 'next/navigation';

import { ProcessingView } from '@/components/processing/processing-view';
import { getRecording, listHighlights, listOutputs } from '@studio/db';

import { requireViewer } from '@/lib/auth/viewer';
import { readDatabase } from '@/lib/data/database';
import { findRecording, parseRecordingId, recentEvents, workerHealth } from '@/lib/data/recordings';

type RecordingPageProps = { params: Promise<{ id: string }> };

const RecordingPage = async ({ params }: RecordingPageProps) => {
  await requireViewer();
  const id = parseRecordingId((await params).id);
  const recording = id ? findRecording(id) : null;

  if (!id || !recording) {
    notFound();
  }

  // Before submission the recording is about its files, not its pipeline.
  if (recording.status === 'DRAFT' || recording.status === 'UPLOADING') {
    redirect(`/recordings/${id}/upload`);
  }

  return (
    <ProcessingView
      initial={recording}
      initialEvents={recentEvents(id)}
      initialWorker={workerHealth()}
      outputs={listOutputs(readDatabase(), id)}
      highlights={listHighlights(readDatabase(), id)}
      reelMode={getRecording(readDatabase(), id).input.reelSettings?.mode ?? 'sections'}
      reelCount={getRecording(readDatabase(), id).input.reelSettings?.count ?? 3}
    />
  );
};

export default RecordingPage;
