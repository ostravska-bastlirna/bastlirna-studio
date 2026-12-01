type Item = {
  recordingId: string;
  state: string;
  sent: number;
  file: { size: number };
};

export type UploadSummary = { recordingId: string; percent: number; failed: boolean };

/**
 * One line for the header: running uploads with their combined progress, otherwise
 * failed ones that need attention. Null when nothing needs the organizer.
 */
export const summarizeUploads = (items: Item[]): UploadSummary | null => {
  const running = items.filter((item) => ['queued', 'uploading', 'paused'].includes(item.state));
  const failed = items.filter((item) => item.state === 'failed');
  const shown = running.length > 0 ? running : failed;
  const [first] = shown;

  if (!first) {
    return null;
  }

  const total = shown.reduce((sum, item) => sum + item.file.size, 0);
  const sent = shown.reduce((sum, item) => sum + Math.min(item.sent, item.file.size), 0);

  return {
    recordingId: first.recordingId,
    percent: total > 0 ? Math.floor((sent / total) * 100) : 0,
    failed: running.length === 0,
  };
};
