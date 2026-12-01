import 'server-only';

import { signViewer } from './signature';

// tus request headers tusd needs; everything else (cookies, Access JWT) stays here.
const FORWARD_REQUEST = [
  'tus-resumable',
  'upload-length',
  'upload-metadata',
  'upload-offset',
  'content-type',
  'content-length',
];

const FORWARD_RESPONSE = [
  'tus-resumable',
  'tus-version',
  'tus-extension',
  'tus-max-size',
  'upload-offset',
  'upload-length',
  'upload-expires',
  'cache-control',
  'content-type',
];

// RFC 3986 path characters tusd allows in upload IDs; dot segments are refused separately.
const ID_SEGMENT = /^[A-Za-z0-9\-._~%!$'()*+,;=:@]+$/;

export const METHODS = ['POST', 'HEAD', 'PATCH', 'DELETE', 'OPTIONS'] as const;

/** `/files/<id>` path below the tusd base, or null for anything unexpected. */
export const uploadPath = (segments: string[]): string | null => {
  if (segments.length === 0) {
    return '';
  }

  if (segments.some((segment) => !ID_SEGMENT.test(segment) || /^\.+$/.test(segment))) {
    return null;
  }

  return segments.join('/');
};

type ForwardInput = {
  request: Request;
  /** Request body to send instead of request.body (e.g. wrapped to count bytes). */
  body?: ReadableStream<Uint8Array> | null;
  path: string;
  tusdUrl: string;
  secret: string;
  viewer: string;
};

/** Streams one tus request to tusd without buffering the body. */
export const forwardToTusd = async ({
  request,
  body,
  path,
  tusdUrl,
  secret,
  viewer,
}: ForwardInput) => {
  const headers = new Headers();

  for (const name of FORWARD_REQUEST) {
    const value = request.headers.get(name);

    if (value !== null) {
      headers.set(name, value);
    }
  }

  for (const [name, value] of Object.entries(signViewer(secret, viewer))) {
    headers.set(name, value);
  }

  const hasBody = request.method === 'POST' || request.method === 'PATCH';
  const upstream = await fetch(`${tusdUrl.replace(/\/$/, '')}/files/${path}`, {
    method: request.method,
    headers,
    body: hasBody ? (body ?? request.body) : null,
    signal: request.signal,
    redirect: 'manual',
    // Required by Node.js for streaming request bodies.
    ...(hasBody ? { duplex: 'half' } : {}),
  } as RequestInit);

  const response = new Headers({ 'cache-control': 'no-store' });

  for (const name of FORWARD_RESPONSE) {
    const value = upstream.headers.get(name);

    if (value !== null) {
      response.set(name, value);
    }
  }

  // tusd answers with its internal URL; the browser must keep talking to /files.
  const location = upstream.headers.get('location');

  if (location) {
    const { pathname } = new URL(location, tusdUrl);

    if (pathname.startsWith('/files/')) {
      response.set('location', pathname);
    }
  }

  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    headers: response,
  });
};
