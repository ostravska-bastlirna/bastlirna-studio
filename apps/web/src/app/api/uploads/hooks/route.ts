import { env } from '@/env';
import { writeDatabase } from '@/lib/data/database';
import { readHead, statObject } from '@/lib/storage/objects';
import { handleHook, type HookRequest } from '@/lib/uploads/hooks';

export const dynamic = 'force-dynamic';

const MAX_BODY_BYTES = 256 * 1024;

/**
 * tusd HTTP hooks. Called by tusd, not by browsers, so proxy.ts skips this path; every
 * hook is authorised by the signed viewer assertion inside it (see lib/uploads/hooks.ts).
 */
export const POST = async (request: Request) => {
  if (!env.TUSD_HOOK_SECRET) {
    return Response.json({ code: 'uploads_not_configured' }, { status: 503 });
  }

  const text = await request.text();

  if (text.length > MAX_BODY_BYTES) {
    return new Response(null, { status: 413 });
  }

  let payload: HookRequest;

  try {
    payload = JSON.parse(text) as HookRequest;
  } catch {
    return new Response(null, { status: 400 });
  }

  if (!payload?.Event?.Upload || !payload.Event.HTTPRequest || typeof payload.Type !== 'string') {
    return new Response(null, { status: 400 });
  }

  const response = await handleHook(payload, {
    db: writeDatabase(),
    secret: env.TUSD_HOOK_SECRET,
    maxUploadBytes: env.MAX_UPLOAD_BYTES,
    readHead,
    statObject,
  });

  return Response.json(response);
};
