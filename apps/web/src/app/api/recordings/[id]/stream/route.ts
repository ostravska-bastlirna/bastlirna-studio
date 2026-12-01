import { ACCESS_HEADER, AccessDeniedError, verifyAccess } from '@/lib/auth/access';
import { eventsAfter, findRecording, parseRecordingId, workerHealth } from '@/lib/data/recordings';

export const dynamic = 'force-dynamic';

const POLL_MS = 1000;
const KEEPALIVE_MS = 15_000;
const MAX_LIFETIME_MS = 10 * 60_000; // the browser reconnects with Last-Event-ID

type RouteContext = { params: Promise<{ id: string }> };

const encoder = new TextEncoder();
const frame = (event: string, data: unknown, id?: number) =>
  encoder.encode(
    `${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
  );

/**
 * Server-Sent Events with the persisted state of one recording. Closing the browser
 * never affects processing; reconnecting resumes logs from Last-Event-ID.
 */
export const GET = async (request: Request, { params }: RouteContext) => {
  try {
    await verifyAccess(request.headers.get(ACCESS_HEADER));
  } catch (error) {
    const forbidden = error instanceof AccessDeniedError && error.reason === 'not_organizer';

    return new Response(null, { status: forbidden ? 403 : 401 });
  }
  const id = parseRecordingId((await params).id);

  if (!id || !findRecording(id)) {
    return new Response(null, { status: 404 });
  }

  const resumeFrom = Number(
    request.headers.get('last-event-id') ?? new URL(request.url).searchParams.get('after') ?? 0,
  );
  let lastEvent = Number.isSafeInteger(resumeFrom) && resumeFrom > 0 ? resumeFrom : 0;

  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      let lastSnapshot = '';
      let lastWorker = '';
      let lastSent = Date.now();
      const started = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;

      const close = () => {
        clearTimeout(timer);
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      };

      const tick = () => {
        if (request.signal.aborted || Date.now() - started > MAX_LIFETIME_MS) {
          close();

          return;
        }

        try {
          const view = findRecording(id);

          if (!view) {
            close();

            return;
          }

          const snapshot = JSON.stringify(view);

          if (snapshot !== lastSnapshot) {
            controller.enqueue(frame('snapshot', view));
            lastSnapshot = snapshot;
            lastSent = Date.now();
          }

          const health = workerHealth();
          const worker = JSON.stringify(health);

          if (worker !== lastWorker) {
            controller.enqueue(frame('worker', health));
            lastWorker = worker;
            lastSent = Date.now();
          }

          for (const event of eventsAfter(id, lastEvent)) {
            controller.enqueue(frame('log', event, event.id));
            lastEvent = event.id;
            lastSent = Date.now();
          }
          if (Date.now() - lastSent > KEEPALIVE_MS) {
            controller.enqueue(encoder.encode(': keepalive\n\n'));
            lastSent = Date.now();
          }
        } catch (error) {
          controller.error(error);

          return;
        }
        timer = setTimeout(tick, POLL_MS);
      };

      request.signal.addEventListener('abort', close);
      tick();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
};
