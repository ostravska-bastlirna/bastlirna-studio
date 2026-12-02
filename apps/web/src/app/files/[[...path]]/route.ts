import { env } from '@/env';
import { ACCESS_HEADER, AccessDeniedError, verifyAccess } from '@/lib/auth/access';
import { createLogger, errorName } from '@/lib/log';
import { apiErrorResponse } from '@/lib/observability/api-error-response';
import { countBytes, uploadPathFields } from '@/lib/uploads/log-fields';
import { forwardToTusd, uploadPath } from '@/lib/uploads/tus-proxy';

export const dynamic = 'force-dynamic';

const log = createLogger('studio_web.upload_proxy');

// What each tus request means for the organizer, for the log message.
const ACTIONS: Record<string, string> = {
  POST: 'create',
  HEAD: 'resume check',
  PATCH: 'chunk',
  DELETE: 'terminate',
  OPTIONS: 'options',
};

type RouteContext = { params: Promise<{ path?: string[] }> };

const numberHeader = (headers: Headers, name: string) => {
  const value = headers.get(name);

  return value === null || value === '' ? undefined : Number(value);
};

/**
 * Resumable uploads: the tus protocol proxied to the internal tusd. proxy.ts skips this
 * path because it would buffer request bodies, so access is verified here. Every request
 * is logged with its outcome, bytes and duration so a stalled upload can be traced.
 */
const handle = async (request: Request, { params }: RouteContext) => {
  const started = performance.now();
  const action = ACTIONS[request.method] ?? request.method;
  let viewer: string;

  try {
    viewer = (await verifyAccess(request.headers.get(ACCESS_HEADER))).email;
  } catch (error) {
    const forbidden = error instanceof AccessDeniedError && error.reason === 'not_organizer';

    log.warn(`upload ${action} refused: ${forbidden ? 'not an organizer' : 'no valid access'}`, {
      method: request.method,
      status: forbidden ? 403 : 401,
    });

    return new Response(null, { status: forbidden ? 403 : 401 });
  }

  if (!env.TUSD_URL || !env.TUSD_HOOK_SECRET) {
    log.error('upload refused: uploads are not configured (TUSD_URL or TUSD_HOOK_SECRET)');

    return apiErrorResponse({
      body: { code: 'uploads_not_configured' },
      status: 503,
      code: 'uploads_not_configured',
      endpoint: 'files',
      message: 'uploads are not configured',
      reported: true,
    });
  }

  const path = uploadPath((await params).path ?? []);

  if (path === null) {
    log.warn(`upload ${action} refused: unexpected path`, { method: request.method, status: 404 });

    return new Response(null, { status: 404 });
  }

  const fields = {
    method: request.method,
    ...uploadPathFields(path),
    offset: numberHeader(request.headers, 'upload-offset'),
    upload_length: numberHeader(request.headers, 'upload-length'),
    content_length: numberHeader(request.headers, 'content-length'),
  };
  const counted = request.method === 'PATCH' && request.body ? countBytes(request.body) : null;

  log.debug(`upload ${action} started`, fields);

  try {
    const response = await forwardToTusd({
      request,
      body: counted?.stream ?? null,
      path,
      tusdUrl: env.TUSD_URL,
      secret: env.TUSD_HOOK_SECRET,
      viewer,
    });
    const durationMs = Math.round(performance.now() - started);
    const received = counted?.received();
    const outcome = {
      ...fields,
      status: response.status,
      duration_ms: durationMs,
      bytes_received: received,
      new_offset: numberHeader(response.headers, 'upload-offset'),
      mbit_per_s:
        received && durationMs > 0
          ? Math.round(((received * 8) / durationMs / 1000) * 10) / 10
          : undefined,
    };

    if (response.status >= 500) {
      log.error(`upload ${action} failed in tusd`, outcome);
    } else if (response.status >= 400) {
      log.warn(`upload ${action} rejected by tusd`, outcome);
    } else {
      log.info(`upload ${action} ok`, outcome);
    }

    return response;
  } catch (error) {
    const outcome = {
      ...fields,
      duration_ms: Math.round(performance.now() - started),
      bytes_received: counted?.received(),
    };

    if (request.signal.aborted) {
      // The browser gave up or lost the connection mid-request; tusd keeps what arrived.
      log.warn(`upload ${action} aborted by the client (connection dropped or cancelled)`, {
        ...outcome,
        status: 499,
      });

      return new Response(null, { status: 499 });
    }

    log.error(`upload ${action} could not reach tusd`, {
      ...outcome,
      status: 502,
      error: errorName(error),
    });

    return apiErrorResponse({
      body: { code: 'upload_service_unavailable' },
      status: 502,
      code: 'upload_service_unavailable',
      endpoint: 'files',
      message: 'tusd unreachable',
      reported: true,
    });
  }
};

export const POST = handle;
export const HEAD = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
