import { env } from '@/env';
import { writeDatabase } from '@/lib/data/database';
import { readHead, statObject } from '@/lib/storage/objects';
import { createLogger } from '@/lib/log';
import { apiErrorResponse } from '@/lib/observability/api-error-response';
import { handleHook, type HookRequest, hookLogFields } from '@/lib/uploads/hooks';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 256 * 1024;

const log = createLogger('studio_web.upload_hooks');

/**
 * tusd HTTP hooks. Called by tusd, not by browsers, so proxy.ts skips this path; every
 * hook is authorised by the signed viewer assertion inside it (see lib/uploads/hooks.ts).
 */
export const POST = async (request: Request) => {
  if (!env.TUSD_HOOK_SECRET) {
    log.error('tusd hook refused: TUSD_HOOK_SECRET is not set');

    return apiErrorResponse({
      body: { code: 'uploads_not_configured' },
      status: 503,
      code: 'uploads_not_configured',
      endpoint: 'uploads_hooks',
      message: 'tusd hook secret is not set',
      reported: true,
    });
  }

  const text = await request.text();

  if (text.length > MAX_BODY_BYTES) {
    log.warn('tusd hook refused: body too large', { bytes: text.length });

    return new Response(null, { status: 413 });
  }

  let payload: HookRequest;

  try {
    payload = JSON.parse(text) as HookRequest;
  } catch {
    log.warn('tusd hook refused: body is not JSON');

    return new Response(null, { status: 400 });
  }

  if (!payload?.Event?.Upload || !payload.Event.HTTPRequest || typeof payload.Type !== 'string') {
    log.warn('tusd hook refused: unexpected shape');

    return new Response(null, { status: 400 });
  }

  const started = performance.now();
  const response = await handleHook(payload, {
    db: writeDatabase(),
    secret: env.TUSD_HOOK_SECRET,
    maxUploadBytes: env.MAX_UPLOAD_BYTES,
    readHead,
    statObject,
  });

  const fields = {
    ...hookLogFields(payload, response),
    duration_ms: Math.round(performance.now() - started),
  };

  if (fields.rejected) {
    log.warn(`tusd ${payload.Type} rejected: ${String(fields.code)}`, fields);
  } else {
    log.info(`tusd ${payload.Type} ok`, fields);
  }

  return Response.json(response);
};
