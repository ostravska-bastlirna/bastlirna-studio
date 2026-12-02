import { STAGE_NAMES, STAGE_STATUSES } from '@studio/contracts';
import type { StudioMetrics } from '@studio/db';

import { renderMetrics } from '../render';

const metrics: StudioMetrics = {
  recordings: {
    DRAFT: 1,
    UPLOADING: 0,
    QUEUED: 2,
    PROCESSING: 0,
    AWAITING_REVIEW: 0,
    RENDERING: 0,
    COMPLETED: 3,
    FAILED: 0,
    CANCELLED: 0,
  },
  stages: STAGE_NAMES.flatMap((stage) =>
    STAGE_STATUSES.map((status) => ({ stage, status, count: stage === 'render' ? 1 : 0 })),
  ),
  stageSeconds: STAGE_NAMES.map((stage) => ({ stage, count: 1, sum: 12.5 })),
  uploads: [{ status: 'uploaded', count: 2, bytes: 4096 }],
  uploadRoles: [{ role: 'camera', bytes: 4096 }],
  artifactBytes: 10,
  artifactCount: 1,
  oldestQueuedSeconds: 30,
  worker: { state: 'paused', reasons: ['low_disk'], seenAt: '2026-12-01T10:00:00.000Z' },
};

describe('renderMetrics', () => {
  const text = renderMetrics(metrics);

  it('writes Prometheus text with typed families', () => {
    expect(text).toContain('# TYPE studio_recordings gauge');
    expect(text).toContain('studio_recordings{status="QUEUED"} 2');
    expect(text).toContain('studio_stages{stage="render",status="pending"} 1');
    expect(text).toContain('studio_worker_state{state="paused"} 1');
    expect(text).toContain('studio_worker_paused_reason{reason="low_disk"} 1');
    expect(text).toContain('studio_worker_last_seen_timestamp_seconds 1796119200');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('only uses fixed enum labels', () => {
    const labels = new Set([...text.matchAll(/(\w+)="[^"]*"/g)].map((match) => match[1]));

    expect([...labels].sort()).toEqual(['reason', 'role', 'stage', 'state', 'status']);
  });
});
