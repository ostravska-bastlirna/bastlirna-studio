import { notFound, redirect } from 'next/navigation';

import { ProcessingView } from '@/components/processing/processing-view';
import { requireViewer } from '@/lib/auth/viewer';
import { findRecording, parseRecordingId, recentEvents } from '@/lib/data/recordings';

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

  return <ProcessingView initial={recording} initialEvents={recentEvents(id)} />;
};

export default RecordingPage;
