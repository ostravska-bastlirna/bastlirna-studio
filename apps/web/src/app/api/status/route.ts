import { ACCESS_HEADER, AccessDeniedError, verifyAccess } from '@/lib/auth/access';
import {
  failureCounts,
  findRecording,
  listRecordings,
  parseRecordingId,
  workerHealth,
} from '@/lib/data/recordings';
import { summarizeStatus } from '@/lib/status/summary';

export const dynamic = 'force-dynamic';

/** Summary for the top status bar: what runs, waits or failed, and why the worker waits. */
export const GET = async (request: Request) => {
  try {
    await verifyAccess(request.headers.get(ACCESS_HEADER));
  } catch (error) {
    const forbidden = error instanceof AccessDeniedError && error.reason === 'not_organizer';

    return new Response(null, { status: forbidden ? 403 : 401 });
  }

  const requestedId = new URL(request.url).searchParams.get('recordingId');
  const recordingId = requestedId === null ? undefined : parseRecordingId(requestedId);
  if (recordingId === null) {
    return new Response(null, { status: 400 });
  }

  const current = recordingId ? findRecording(recordingId) : null;
  const recordings = recordingId ? (current ? [current] : []) : listRecordings();

  return Response.json(
    summarizeStatus(recordings, workerHealth(), failureCounts(recordings), recordingId),
    {
      headers: { 'cache-control': 'private, no-store' },
    },
  );
};
