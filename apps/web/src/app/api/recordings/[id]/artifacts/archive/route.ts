import { downloadZip } from 'client-zip';

import { listOutputs, type ArtifactView } from '@studio/db';

import { ACCESS_HEADER, AccessDeniedError, verifyAccess } from '@/lib/auth/access';
import { readDatabase } from '@/lib/data/database';
import { parseRecordingId } from '@/lib/data/recordings';
import { fetchObject } from '@/lib/storage/objects';

export const dynamic = 'force-dynamic';

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Path inside the archive: the object key without `recordings/<id>/`, so outputs and
 * previews with the same file name (for example a reel and its preview) never collide.
 */
export const archiveEntryName = (recordingId: string, objectKey: string) => {
  const prefix = `recordings/${recordingId}/`;

  return objectKey.startsWith(prefix) ? objectKey.slice(prefix.length) : objectKey;
};

async function* entries(recordingId: string, outputs: ArtifactView[]) {
  for (const item of outputs) {
    // Fetched lazily, one object at a time, so nothing is buffered beyond the stream.
    const upstream = await fetchObject(item.objectKey, null);

    if (!upstream.ok || !upstream.body) {
      throw new Error(`Object storage GET failed with ${upstream.status}`);
    }

    yield {
      name: archiveEntryName(recordingId, item.objectKey),
      input: upstream.body,
      size: item.sizeBytes,
      lastModified: new Date(item.createdAt),
    };
  }
}

/** All outputs of a recording as one streamed ZIP (stored, ZIP64 when needed). */
export const GET = async (request: Request, { params }: RouteContext) => {
  try {
    await verifyAccess(request.headers.get(ACCESS_HEADER));
  } catch (error) {
    const forbidden = error instanceof AccessDeniedError && error.reason === 'not_organizer';

    return new Response(null, { status: forbidden ? 403 : 401 });
  }

  const recordingId = parseRecordingId((await params).id);
  const finalOnly = new URL(request.url).searchParams.get('final') === '1';
  const outputs = recordingId
    ? listOutputs(readDatabase(), recordingId).filter(
        (item) => !finalOnly || item.kind !== 'preview',
      )
    : [];

  if (!recordingId || outputs.length === 0) {
    return new Response(null, { status: 404 });
  }

  const zip = downloadZip(entries(recordingId, outputs), {
    metadata: outputs.map((item) => ({
      name: archiveEntryName(recordingId, item.objectKey),
      size: item.sizeBytes,
    })),
  });

  const headers = new Headers(zip.headers);
  headers.set('content-type', 'application/zip');
  headers.set('cache-control', 'private, no-store');
  // The name comes from the validated recording ID, never from user input.
  headers.set('content-disposition', `attachment; filename="vystupy-${recordingId}.zip"`);

  return new Response(zip.body, { status: 200, headers });
};
