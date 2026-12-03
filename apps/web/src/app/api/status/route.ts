import { ACCESS_HEADER, AccessDeniedError, verifyAccess } from '@/lib/auth/access';
import { failureCounts, listRecordings, workerHealth } from '@/lib/data/recordings';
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

  const recordings = listRecordings();

  return Response.json(summarizeStatus(recordings, workerHealth(), failureCounts(recordings)), {
    headers: { 'cache-control': 'private, no-store' },
  });
};
