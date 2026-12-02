import { reportUploadEvent } from '../upload-report';
import {
  checkStalled,
  forgetUpload,
  getEntries,
  type LocalUpload,
  STALL_NOTICE_MS,
  STALL_RESTART_MS,
  startUpload,
  stopRecordingUploads,
} from '../upload-store';

const created: { start: jest.Mock; abort: jest.Mock }[] = [];

jest.mock('tus-js-client', () => ({
  Upload: jest.fn().mockImplementation(() => {
    const client = {
      start: jest.fn(),
      abort: jest.fn().mockResolvedValue(undefined),
      findPreviousUploads: jest.fn().mockResolvedValue([]),
      resumeFromPreviousUpload: jest.fn(),
    };

    created.push(client);

    return client;
  }),
}));

jest.mock('../upload-report', () => ({ reportUploadEvent: jest.fn() }));

const item: LocalUpload = {
  key: 'video-1',
  recordingId: '01JD4M3K8Q2W5X7Y9Z0ABCDEFG',
  role: 'video',
  part: 1,
  file: { name: 'x.mp4', size: 1000, type: 'video/mp4' } as File,
  state: 'queued',
  sent: 120,
  speed: null,
  error: null,
};

const entry = () => getEntries()[`${item.recordingId}:${item.key}`];

describe('upload watchdog', () => {
  beforeEach(() => {
    created.length = 0;
    jest.mocked(reportUploadEvent).mockClear();
  });

  afterEach(() => forgetUpload(item.recordingId, item.key));

  it('shows an upload without progress as stalled', () => {
    const now = performance.now();

    startUpload(item);
    checkStalled(now + STALL_NOTICE_MS + 1000);

    expect(entry()?.note?.kind).toBe('stalled');
    expect(created).toHaveLength(1);
  });

  it('restarts a hung upload and reports why', () => {
    const now = performance.now();

    startUpload(item);
    checkStalled(now + STALL_RESTART_MS + 1000);

    expect(created).toHaveLength(2);
    expect(created[0]?.abort).toHaveBeenCalled();
    expect(entry()?.note?.kind).toBe('restarting');
    expect(jest.mocked(reportUploadEvent).mock.calls.map(([event]) => event)).toEqual([
      'started',
      'stalled',
      'restarted',
    ]);
  });

  it('leaves offline uploads alone', () => {
    const now = performance.now();

    startUpload(item);
    // Simulate the offline note the keeper sets.
    const current = entry();

    expect(current).toBeDefined();
    Object.assign(current ?? {}, { note: { kind: 'offline' } });
    checkStalled(now + STALL_RESTART_MS + 1000);

    expect(created).toHaveLength(1);
  });
});

it('stops and forgets every upload of a deleted recording while keeping others', async () => {
  const other = { ...item, recordingId: '01JD4M3K8Q2W5X7Y9Z0ABCDEFH' };
  startUpload(item);
  startUpload({ ...item, key: 'video-2', part: 2 });
  startUpload(other);
  await stopRecordingUploads(item.recordingId);
  expect(Object.values(getEntries()).map((entry) => entry.recordingId)).toEqual([
    other.recordingId,
  ]);
  expect(created.at(-3)?.abort).toHaveBeenCalled();
  expect(created.at(-2)?.abort).toHaveBeenCalled();
  expect(created.at(-1)?.abort).not.toHaveBeenCalled();
  forgetUpload(other.recordingId, other.key);
});
