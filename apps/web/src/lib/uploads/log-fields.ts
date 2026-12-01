import type { LogFields } from '@/lib/log';

const PART = /^part-(\d+)/;

/**
 * Loggable identity of a tus upload path (`recordings/<id>/originals/<role>/part-NN-…`):
 * recording ID, role and part number. The rest of the key carries the file name and
 * stays out of the logs.
 */
export const uploadPathFields = (path: string): LogFields => {
  const [area, recordingId, kind, role, name] = path.split('/');

  if (area !== 'recordings' || kind !== 'originals' || !recordingId) {
    return {};
  }

  const part = PART.exec(name ?? '')?.[1];

  return { recording_id: recordingId, role, part: part ? Number(part) : undefined };
};

/** Counts the bytes a streamed request body delivers, without buffering it. */
export const countBytes = (
  body: ReadableStream<Uint8Array>,
): { stream: ReadableStream<Uint8Array>; received: () => number } => {
  let received = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, controller) => {
      received += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });

  return { stream: body.pipeThrough(counter), received: () => received };
};
