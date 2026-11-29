import type { StageProgressView } from '@studio/db';

import { padState } from '../pipeline-trace';

const stage = (overrides: Partial<StageProgressView>): StageProgressView => ({
  name: 'transcript',
  status: 'pending',
  attempt: 0,
  maxAttempts: 2,
  progress: null,
  errorCode: null,
  startedAt: null,
  finishedAt: null,
  heartbeatAt: null,
  ...overrides,
});

describe('padState', () => {
  it.each([
    ['succeeded', 'done'],
    ['running', 'running'],
    ['failed', 'failed'],
    ['cancelled', 'cancelled'],
    ['pending', 'pending'],
  ] as const)('maps %s to %s', (status, expected) => {
    expect(padState(stage({ status }), 'PROCESSING')).toBe(expected);
  });

  it('marks the pending review as waiting only while the recording awaits review', () => {
    expect(padState(stage({ name: 'review' }), 'AWAITING_REVIEW')).toBe('waiting');
    expect(padState(stage({ name: 'review' }), 'PROCESSING')).toBe('pending');
  });
});
