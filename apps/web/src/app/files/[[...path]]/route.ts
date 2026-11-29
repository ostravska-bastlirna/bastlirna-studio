import { env } from '@/env';
import { ACCESS_HEADER, AccessDeniedError, verifyAccess } from '@/lib/auth/access';
import { forwardToTusd, uploadPath } from '@/lib/uploads/tus-proxy';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ path?: string[] }> };

/**
 * Resumable uploads: the tus protocol proxied to the internal tusd. proxy.ts skips this
 * path because it would buffer request bodies, so access is verified here.
 */
const handle = async (request: Request, { params }: RouteContext) => {
  let viewer: string;

  try {
    viewer = (await verifyAccess(request.headers.get(ACCESS_HEADER))).email;
  } catch (error) {
    const forbidden = error instanceof AccessDeniedError && error.reason === 'not_organizer';

    return new Response(null, { status: forbidden ? 403 : 401 });
  }

  if (!env.TUSD_URL || !env.TUSD_HOOK_SECRET) {
    return Response.json({ code: 'uploads_not_configured' }, { status: 503 });
  }

  const path = uploadPath((await params).path ?? []);

  if (path === null) {
    return new Response(null, { status: 404 });
  }

  try {
    return await forwardToTusd({
      request,
      path,
      tusdUrl: env.TUSD_URL,
      secret: env.TUSD_HOOK_SECRET,
      viewer,
    });
  } catch (error) {
    if (request.signal.aborted) {
      return new Response(null, { status: 499 });
    }

    console.error('upload proxy failed', error instanceof Error ? error.name : 'unknown');

    return Response.json({ code: 'upload_service_unavailable' }, { status: 502 });
  }
};

export const POST = handle;
export const HEAD = handle;
export const PATCH = handle;
export const DELETE = handle;
export const OPTIONS = handle;
