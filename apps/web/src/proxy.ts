import { type NextRequest, NextResponse } from 'next/server';

import { ACCESS_HEADER, AccessDeniedError, verifyAccess } from '@/lib/auth/access';

// First gate for every request. Pages and route handlers verify again (requireViewer).
export const proxy = async (request: NextRequest) => {
  try {
    await verifyAccess(request.headers.get(ACCESS_HEADER));

    return NextResponse.next();
  } catch (error) {
    const status =
      error instanceof AccessDeniedError && error.reason === 'not_organizer' ? 403 : 401;

    return new NextResponse(status === 403 ? 'Forbidden' : 'Unauthorized', { status });
  }
};

export const config = {
  // /files streams large bodies (proxy.ts would buffer them), /api/uploads/hooks is
  // called by tusd (both authorise in their route handlers) and /api/health is the
  // container health check, which returns only ok or error. /api/metrics is scraped by
  // Prometheus with a bearer token checked in its route handler.
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|files/|files$|api/uploads/hooks$|api/health$|api/metrics$).*)',
  ],
};
