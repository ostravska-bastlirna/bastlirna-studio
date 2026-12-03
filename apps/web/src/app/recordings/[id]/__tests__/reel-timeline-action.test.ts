import { saveReelTimelineAction } from '../actions';
import { requireViewer } from '@/lib/auth/viewer';
import { saveReelTimeline } from '@studio/db';

jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('@/lib/auth/viewer', () => ({ requireViewer: jest.fn() }));
jest.mock('@/lib/data/database', () => ({ writeDatabase: () => ({}) }));
jest.mock('@studio/db', () => ({
  ...jest.requireActual('@studio/db'),
  saveReelTimeline: jest.fn(),
}));
const id = '01KBE0C0000000000000000000';

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireViewer).mockResolvedValue({ email: 'org@example.test' });
});
it('authenticates and forwards the preview version and exclusions', async () => {
  const cuts = [{ start: 2, end: 5 }];
  expect(await saveReelTimelineAction(id, 'H01', id, '2:now', cuts)).toBeNull();
  expect(saveReelTimeline).toHaveBeenCalledWith(
    {},
    id,
    'H01',
    id,
    '2:now',
    cuts,
    'org@example.test',
  );
});
it('refuses unauthenticated timeline changes', async () => {
  jest.mocked(requireViewer).mockRejectedValue(new Error('unauthorized'));
  await expect(
    saveReelTimelineAction(id, 'H01', id, '2:now', [{ start: 2, end: 5 }]),
  ).rejects.toThrow('unauthorized');
  expect(saveReelTimeline).not.toHaveBeenCalled();
});
it.each([[], [{ start: 5, end: 2 }], [{ start: 0, end: Infinity }]].map((cuts) => [cuts]))(
  'rejects malformed ranges %j',
  async (cuts) => {
    expect(await saveReelTimelineAction(id, 'H01', id, '2:now', cuts)).toEqual({
      error: 'invalid_input',
    });
    expect(saveReelTimeline).not.toHaveBeenCalled();
  },
);
