import type { RecordingStatus, StageName, StageStatus } from '@studio/contracts';
import type { RecordingProgressView, WorkerHealthView } from '@studio/db';

import { summarizeStatus } from '../summary';

const READY: WorkerHealthView = { state: 'ready', reasons: [], seenAt: '2026-12-02T10:00:00Z' };

const recording = (
  id: string,
  status: RecordingStatus,
  stages: [StageName, StageStatus][] = [],
): RecordingProgressView => ({
  id,
  status,
  statusReason: null,
  talkTitle: `talk ${id}`,
  speakerName: 'speaker',
  eventName: 'event',
  eventDate: '2026-12-01',
  profile: 'standard' as RecordingProgressView['profile'],
  mode: 'full',
  updatedAt: '2026-12-02T10:00:00Z',
  revision: 1,
  stages: stages.map(([name, stageStatus]) => ({
    name,
    status: stageStatus,
    attempt: 1,
    maxAttempts: 3,
    progress: null,
    errorCode: null,
    startedAt: null,
    finishedAt: null,
    heartbeatAt: null,
  })),
});

describe('summarizeStatus', () => {
  it('is empty when nothing runs, waits or failed', () => {
    expect(summarizeStatus([recording('a', 'COMPLETED'), recording('b', 'DRAFT')], READY)).toEqual({
      tone: 'idle',
      segments: [],
      worker: null,
    });
  });

  it('reports the current failed recording by its failed stage', () => {
    const summary = summarizeStatus(
      [
        recording('a', 'FAILED', [
          ['transcript', 'succeeded'],
          ['highlights', 'failed'],
          ['previews', 'pending'],
        ]),
      ],
      READY,
      {},
      'a',
    );

    expect(summary.segments).toEqual([
      { kind: 'failed', items: [{ id: 'a', title: 'talk a', stage: 'highlights' }] },
    ]);
  });

  it('separates running work from work that waits for a stage to start', () => {
    const summary = summarizeStatus(
      [
        recording('run', 'PROCESSING', [
          ['probe', 'succeeded'],
          ['transcript', 'running'],
        ]),
        recording('queued', 'QUEUED', [['ingest', 'pending']]),
        recording('between', 'PROCESSING', [
          ['probe', 'succeeded'],
          ['proxy', 'pending'],
        ]),
      ],
      READY,
    );

    expect(summary.segments).toEqual([
      {
        kind: 'waiting',
        items: [
          { id: 'queued', title: 'talk queued', stage: null },
          { id: 'between', title: 'talk between', stage: null },
        ],
      },
      { kind: 'running', items: [{ id: 'run', title: 'talk run', stage: 'transcript' }] },
    ]);
    expect(summary.worker).toBeNull();
  });

  it('tones the bar azure while work is in progress, amber on a failure', () => {
    const running = recording('r', 'PROCESSING', [['transcript', 'running']]);
    const failed = recording('f', 'FAILED', [['highlights', 'failed']]);

    expect(summarizeStatus([running], READY).tone).toBe('active');
    expect(summarizeStatus([recording('v', 'AWAITING_REVIEW')], READY).tone).toBe('error');
    expect(summarizeStatus([running, failed], READY, { f: 1 }).tone).toBe('active');
    // A retried recording runs again: back to azure.
    expect(
      summarizeStatus([recording('f', 'PROCESSING', [['highlights', 'running']])], READY).tone,
    ).toBe('active');
  });

  it('turns red once the same stage failed again', () => {
    const failed = recording('f', 'FAILED', [['highlights', 'failed']]);

    expect(summarizeStatus([failed], READY, { f: 2 }, 'f').tone).toBe('critical');
  });

  it('orders segments by urgency', () => {
    const summary = summarizeStatus(
      [
        recording('r', 'AWAITING_REVIEW'),
        recording('p', 'RENDERING', [['render', 'running']]),
        recording('f', 'FAILED'),
        recording('q', 'QUEUED'),
      ],
      READY,
    );

    expect(summary.segments.map((segment) => segment.kind)).toEqual([
      'waiting',
      'running',
      'review',
    ]);
  });

  it('explains a wait with the worker pause reasons, such as the scheduler lease', () => {
    const summary = summarizeStatus([recording('q', 'QUEUED')], {
      state: 'paused',
      reasons: ['scheduler_busy'],
      seenAt: '2026-12-02T10:00:00Z',
    });

    expect(summary.worker).toEqual({ state: 'paused', reasons: ['scheduler_busy'] });
  });

  it('reports a silent worker only when something waits for it', () => {
    const silent: WorkerHealthView = { state: 'silent', reasons: [], seenAt: null };

    expect(summarizeStatus([recording('q', 'QUEUED')], silent).worker).toEqual({
      state: 'silent',
      reasons: [],
    });
    expect(summarizeStatus([recording('c', 'COMPLETED')], silent).worker).toBeNull();
    expect(
      summarizeStatus([recording('p', 'PROCESSING', [['render', 'running']])], silent).worker,
    ).toBeNull();
  });
});

test('keeps past failures out of active status and exposes them as optional history', () => {
  const summary = summarizeStatus(
    [
      recording('old', 'FAILED', [['reels', 'failed']]),
      recording('current', 'PROCESSING', [['highlights', 'running']]),
    ],
    READY,
    { old: 4 },
  );
  expect(summary.tone).toBe('active');
  expect(summary.segments.map((s) => s.kind)).toEqual(['running']);
  expect(summary.history).toEqual([{ id: 'old', title: 'talk old', stage: 'reels' }]);
});

test('scopes detail status to the open recording', () => {
  const summary = summarizeStatus(
    [recording('old', 'FAILED', [['reels', 'failed']]), recording('current', 'COMPLETED')],
    READY,
    { old: 4 },
    'current',
  );
  expect(summary.tone).toBe('idle');
  expect(summary.segments).toEqual([]);
});
