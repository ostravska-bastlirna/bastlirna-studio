import { formatDuration, pipelineSeconds } from '../pipeline-duration';

const stage = (status: string, startedAt: string | null, finishedAt: string | null) => ({
  status,
  startedAt,
  finishedAt,
});

describe('pipelineSeconds', () => {
  it('sums succeeded stages and skips the time between them', () => {
    expect(
      pipelineSeconds([
        stage('succeeded', '2026-12-03T08:00:00.000Z', '2026-12-03T08:01:30.000Z'),
        // An hour waiting for review in between is not processing time.
        stage('succeeded', '2026-12-03T09:00:00.000Z', '2026-12-03T09:10:00.400Z'),
      ]),
    ).toBe(690);
  });

  it('ignores stages that did not succeed or lack a time', () => {
    expect(
      pipelineSeconds([
        stage('succeeded', '2026-12-03T08:00:00.000Z', '2026-12-03T08:00:10.000Z'),
        stage('failed', '2026-12-03T08:00:10.000Z', '2026-12-03T08:05:00.000Z'),
        stage('succeeded', null, '2026-12-03T08:06:00.000Z'),
      ]),
    ).toBe(10);
  });

  it('returns null when nothing can be measured', () => {
    expect(pipelineSeconds([])).toBeNull();
    expect(pipelineSeconds([stage('pending', null, null)])).toBeNull();
  });
});

describe('formatDuration', () => {
  it('uses the largest unit needed', () => {
    expect(formatDuration(9)).toBe('9 s');
    expect(formatDuration(249)).toBe('4 min 9 s');
    expect(formatDuration(3849)).toBe('1 h 4 min 9 s');
  });
});
