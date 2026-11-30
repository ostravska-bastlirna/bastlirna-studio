import { getArtifact } from '@studio/db';

import { ACCESS_HEADER, AccessDeniedError, verifyAccess } from '@/lib/auth/access';
import { readDatabase } from '@/lib/data/database';
import { parseRecordingId } from '@/lib/data/recordings';
import { fetchObject } from '@/lib/storage/objects';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ id: string; artifactId: string }> };

const PASS_THROUGH = ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

/**
 * Download or play an output. Range requests pass through to RustFS, so the browser can
 * seek in long videos without the app reading the whole file.
 */
export const GET = async (request: Request, { params }: RouteContext) => {
  try {
    await verifyAccess(request.headers.get(ACCESS_HEADER));
  } catch (error) {
    const forbidden = error instanceof AccessDeniedError && error.reason === 'not_organizer';

    return new Response(null, { status: forbidden ? 403 : 401 });
  }

  const { id, artifactId } = await params;
  const recordingId = parseRecordingId(id);
  const artifact =
    recordingId && parseRecordingId(artifactId)
      ? getArtifact(readDatabase(), recordingId, artifactId)
      : null;

  if (!artifact) {
    return new Response(null, { status: 404 });
  }

  const upstream = await fetchObject(artifact.objectKey, request.headers.get('range'));

  if (!upstream.ok) {
    return new Response(null, { status: upstream.status === 416 ? 416 : 502 });
  }

  const headers = new Headers({
    'content-type': artifact.contentType,
    'cache-control': 'private, no-store',
    // File names come from ID-based object keys, never from user input.
    'content-disposition': `${new URL(request.url).searchParams.has('download') ? 'attachment' : 'inline'}; filename="${artifact.fileName}"`,
  });

  for (const name of PASS_THROUGH) {
    const value = upstream.headers.get(name);

    if (value !== null) {
      headers.set(name, value);
    }
  }

  return new Response(upstream.body, { status: upstream.status, headers });
};
