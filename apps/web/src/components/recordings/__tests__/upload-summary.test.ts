import { summarizeUploads } from '../upload-summary';

const item = (state: string, sent: number, size: number, recordingId = 'r1') => ({
  recordingId,
  state,
  sent,
  file: { size },
});

describe('summarizeUploads', () => {
  it('is empty when nothing runs or failed', () => {
    expect(summarizeUploads([])).toBeNull();
    expect(summarizeUploads([item('verifying', 10, 10)])).toBeNull();
  });

  it('combines the progress of running uploads', () => {
    expect(
      summarizeUploads([
        item('uploading', 958, 1700),
        item('queued', 0, 300),
        item('failed', 5, 10),
      ]),
    ).toEqual({ recordingId: 'r1', percent: 47, failed: false });
  });

  it('points at failed uploads when none runs', () => {
    expect(summarizeUploads([item('failed', 958, 1700, 'r2')])).toEqual({
      recordingId: 'r2',
      percent: 56,
      failed: true,
    });
  });
});
