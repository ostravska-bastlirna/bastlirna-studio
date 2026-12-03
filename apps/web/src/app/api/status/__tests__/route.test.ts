import { GET } from '../route';

jest.mock('@/lib/auth/access', () => ({
  ACCESS_HEADER: 'Cf-Access-Jwt-Assertion',
  verifyAccess: async () => ({}),
}));
jest.mock('@/lib/data/recordings', () => ({
  listRecordings: () => [],
  findRecording: (id: string) => ({
    id,
    talkTitle: 'Older recording',
    status: 'AWAITING_REVIEW',
    stages: [],
  }),
  parseRecordingId: (id: string) => (id.length === 26 ? id : null),
  failureCounts: () => ({}),
  workerHealth: () => ({ state: 'ready', reasons: [], seenAt: null }),
}));

test('loads the open recording even when it is outside the recent overview', async () => {
  const response = await GET(
    new Request('https://studio.test/api/status?recordingId=00000000000000000000000001'),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    tone: 'error',
    segments: [{ kind: 'review', items: [{ id: '00000000000000000000000001' }] }],
  });
});
