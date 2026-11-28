import {
  buildStagePlan,
  canTransitionRecording,
  canTransitionStage,
  RECORDING_STATUSES,
  RECORDING_TRANSITIONS,
  STAGE_NAMES,
} from '..';

describe('recording transitions', () => {
  it('covers every status', () => {
    expect(Object.keys(RECORDING_TRANSITIONS).sort()).toEqual([...RECORDING_STATUSES].sort());
  });

  it.each([
    ['UPLOADING', 'QUEUED'],
    ['QUEUED', 'PROCESSING'],
    ['PROCESSING', 'AWAITING_REVIEW'],
    ['AWAITING_REVIEW', 'RENDERING'],
    ['RENDERING', 'COMPLETED'],
    ['FAILED', 'QUEUED'],
  ] as const)('allows %s → %s', (from, to) => {
    expect(canTransitionRecording(from, to)).toBe(true);
  });

  it.each([
    ['DRAFT', 'QUEUED'],
    ['UPLOADING', 'PROCESSING'],
    ['COMPLETED', 'QUEUED'],
    ['CANCELLED', 'QUEUED'],
    ['QUEUED', 'COMPLETED'],
  ] as const)('rejects %s → %s', (from, to) => {
    expect(canTransitionRecording(from, to)).toBe(false);
  });
});

describe('stage transitions', () => {
  it('allows retry and invalidation paths and forbids leaving cancelled', () => {
    expect(canTransitionStage('failed', 'pending')).toBe(true);
    expect(canTransitionStage('succeeded', 'invalidated')).toBe(true);
    expect(canTransitionStage('invalidated', 'pending')).toBe(true);
    expect(canTransitionStage('succeeded', 'running')).toBe(false);
    expect(canTransitionStage('cancelled', 'pending')).toBe(false);
  });
});

describe('stage plan', () => {
  it('keeps the canonical order', () => {
    const plan = buildStagePlan({
      profile: 'camera_mic_screen',
      outputs: ['lecture_video', 'reels'],
    });
    const order = plan.map((name) => STAGE_NAMES.indexOf(name));

    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('skips sync for a single video', () => {
    expect(buildStagePlan({ profile: 'single_video', outputs: ['transcript'] })).not.toContain(
      'sync',
    );
    expect(buildStagePlan({ profile: 'camera_mic', outputs: ['transcript'] })).toContain('sync');
  });

  it('builds only transcript-related stages for a transcript-only request', () => {
    expect(buildStagePlan({ profile: 'camera_mic', outputs: ['transcript'] })).toEqual([
      'ingest',
      'join',
      'probe',
      'proxy',
      'audio',
      'sync',
      'transcript',
      'review',
      'metadata',
      'persist',
    ]);
  });

  it('adds render stages only for the lecture video and reel stages only for reels', () => {
    const lecture = buildStagePlan({ profile: 'camera_mic', outputs: ['lecture_video'] });
    const reels = buildStagePlan({ profile: 'camera_mic', outputs: ['reels'] });

    expect(lecture).toEqual(expect.arrayContaining(['edit_plan', 'layout', 'render', 'check']));
    expect(lecture).not.toContain('reels');
    expect(reels).toEqual(expect.arrayContaining(['highlights', 'previews', 'reels', 'check']));
    expect(reels).not.toContain('render');
  });
});
