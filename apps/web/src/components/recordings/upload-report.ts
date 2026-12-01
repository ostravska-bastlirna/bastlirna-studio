import type { UploadClientEvent, UploadClientEventBody } from '@/lib/uploads/client-events';

type Item = {
  recordingId: string;
  role: string;
  part: number;
  sent: number;
  file: { size: number };
};

type Extra = Partial<
  Pick<UploadClientEventBody, 'attempt' | 'delayMs' | 'status' | 'code' | 'stalledMs'>
>;

type NetworkInformation = { effectiveType?: string };

/** Body sent to /api/uploads/events: IDs, sizes and timings only, never the file name. */
export const uploadEventBody = (
  event: UploadClientEvent,
  item: Item,
  extra: Extra = {},
): UploadClientEventBody => {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection;

  return {
    event,
    recordingId: item.recordingId,
    role: item.role as UploadClientEventBody['role'],
    part: item.part,
    sizeBytes: item.file.size,
    sentBytes: Math.min(item.sent, item.file.size),
    online: navigator.onLine,
    visible: document.visibilityState === 'visible',
    ...(connection?.effectiveType ? { effectiveType: connection.effectiveType } : {}),
    ...extra,
  };
};

/**
 * Fire-and-forget report to the server log. `keepalive` lets it leave while the page is
 * being hidden; failures are ignored (the upload itself must never wait on logging).
 */
export const reportUploadEvent = (event: UploadClientEvent, item: Item, extra: Extra = {}) => {
  try {
    void fetch('/api/uploads/events', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(uploadEventBody(event, item, extra)),
      keepalive: true,
      credentials: 'same-origin',
    }).catch(() => undefined);
  } catch {
    // No fetch (tests, very old browsers): nothing to report to.
  }
};
