import { ACCESS_HEADER, verifyAccess } from '@/lib/auth/access';
import { createLogger } from '@/lib/log';
import { uploadClientEventSchema } from '@/lib/uploads/client-events';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 2048;
const log = createLogger('studio_web.upload_client');

const WARN = new Set(['retrying', 'failed', 'stalled', 'restarted', 'offline', 'wake_lock_denied']);

/**
 * Upload events reported by the browser (retries, dropped connections, a phone screen
 * going off), logged so a stalled upload shows the client's side too. Only IDs, sizes,
 * statuses and timings are accepted; the file name never leaves the browser here.
 */
export const POST = async (request: Request) => {
  try {
    await verifyAccess(request.headers.get(ACCESS_HEADER));
  } catch {
    return new Response(null, { status: 401 });
  }

  const text = await request.text();

  if (text.length > MAX_BODY_BYTES) {
    return new Response(null, { status: 413 });
  }

  let parsed;

  try {
    parsed = uploadClientEventSchema.safeParse(JSON.parse(text));
  } catch {
    return new Response(null, { status: 400 });
  }

  if (!parsed.success) {
    return new Response(null, { status: 400 });
  }

  const body = parsed.data;
  const fields = {
    recording_id: body.recordingId,
    role: body.role,
    part: body.part,
    size_bytes: body.sizeBytes,
    sent_bytes: body.sentBytes,
    percent: body.sizeBytes > 0 ? Math.floor((body.sentBytes / body.sizeBytes) * 100) : 0,
    attempt: body.attempt,
    delay_ms: body.delayMs,
    status: body.status,
    code: body.code,
    stalled_ms: body.stalledMs,
    online: body.online,
    visible: body.visible,
    network: body.effectiveType,
    user_agent_mobile: /Mobi|Android/i.test(request.headers.get('user-agent') ?? ''),
  };

  if (WARN.has(body.event)) {
    log.warn(`browser: upload ${body.event}`, fields);
  } else {
    log.info(`browser: upload ${body.event}`, fields);
  }

  return new Response(null, { status: 204 });
};
