import { summarizeUploads } from '../upload-summary';

const item = (
  state: string,
  sent: number,
  size: number,
  recordingId = 'r1',
  speed: number | null = null,
) => ({
  recordingId,
  state,
  sent,
  speed,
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
    ).toEqual({ recordingId: 'r1', percent: 47, failed: false, remainingMs: null });
  });

  it('points at failed uploads when none runs', () => {
    expect(summarizeUploads([item('failed', 958, 1700, 'r2')])).toEqual({
      recordingId: 'r2',
      percent: 56,
      failed: true,
      remainingMs: null,
    });
  });

  it('estimates the time left from the combined speed of sending parts', () => {
    expect(
      summarizeUploads([
        item('uploading', 400, 1000, 'r1', 100),
        item('uploading', 0, 600, 'r1', 200),
        item('paused', 0, 5000),
      ])?.remainingMs,
    ).toBe(4000);
  });

  it('has no estimate while a sending part has no speed yet', () => {
    expect(
      summarizeUploads([item('uploading', 400, 1000, 'r1', 100), item('uploading', 0, 600)])
        ?.remainingMs,
    ).toBeNull();
  });
});
