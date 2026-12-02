import { ADMISSION_REASONS, WORKER_STATES, type StudioMetrics } from '@studio/db';

/**
 * Prometheus text exposition (version 0.0.4) of the Studio metrics. Labels are fixed enums
 * only (status, stage, role, worker state, reason), so the series count is bounded.
 */

type Sample = { labels?: Record<string, string>; value: number };

const escape = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');

const family = (name: string, type: 'gauge' | 'counter', help: string, samples: Sample[]) => [
  `# HELP ${name} ${help}`,
  `# TYPE ${name} ${type}`,
  ...samples.map(({ labels, value }) => {
    const text = labels
      ? `{${Object.entries(labels)
          .map(([key, label]) => `${key}="${escape(label)}"`)
          .join(',')}}`
      : '';

    return `${name}${text} ${Number.isFinite(value) ? value : 0}`;
  }),
];

export const renderMetrics = (metrics: StudioMetrics): string =>
  [
    ...family(
      'studio_recordings',
      'gauge',
      'Recordings by lifecycle status.',
      Object.entries(metrics.recordings).map(([status, value]) => ({ labels: { status }, value })),
    ),
    ...family(
      'studio_stages',
      'gauge',
      'Pipeline stages by name and status.',
      metrics.stages.map(({ stage, status, count }) => ({
        labels: { stage, status },
        value: count,
      })),
    ),
    ...family(
      'studio_stage_succeeded_seconds_sum',
      'counter',
      'Total wall time of succeeded stages.',
      metrics.stageSeconds.map(({ stage, sum }) => ({ labels: { stage }, value: sum })),
    ),
    ...family(
      'studio_stage_succeeded_count',
      'counter',
      'Number of succeeded stage runs.',
      metrics.stageSeconds.map(({ stage, count }) => ({ labels: { stage }, value: count })),
    ),
    ...family(
      'studio_uploads',
      'gauge',
      'Upload parts by status.',
      metrics.uploads.map(({ status, count }) => ({ labels: { status }, value: count })),
    ),
    ...family(
      'studio_upload_bytes',
      'gauge',
      'Declared size of upload parts by status.',
      metrics.uploads.map(({ status, bytes }) => ({ labels: { status }, value: bytes })),
    ),
    ...family(
      'studio_uploaded_bytes_by_role',
      'gauge',
      'Size of accepted upload parts by source role.',
      metrics.uploadRoles.map(({ role, bytes }) => ({ labels: { role }, value: bytes })),
    ),
    ...family('studio_artifacts', 'gauge', 'Available stored artifacts.', [
      { value: metrics.artifactCount },
    ]),
    ...family('studio_artifact_bytes', 'gauge', 'Size of available stored artifacts.', [
      { value: metrics.artifactBytes },
    ]),
    ...family(
      'studio_oldest_queued_seconds',
      'gauge',
      'Age of the oldest queued recording, 0 when none waits.',
      [{ value: metrics.oldestQueuedSeconds }],
    ),
    ...family(
      'studio_worker_state',
      'gauge',
      'Worker side state: 1 for the current one.',
      WORKER_STATES.map((state) => ({
        labels: { state },
        value: metrics.worker.state === state ? 1 : 0,
      })),
    ),
    ...family(
      'studio_worker_paused_reason',
      'gauge',
      'Why workers paused admission: 1 for each active reason.',
      ADMISSION_REASONS.map((reason) => ({
        labels: { reason },
        value: metrics.worker.reasons.includes(reason) ? 1 : 0,
      })),
    ),
    ...family(
      'studio_worker_last_seen_timestamp_seconds',
      'gauge',
      'Unix time of the latest worker report, 0 when none reported.',
      [{ value: metrics.worker.seenAt ? Date.parse(metrics.worker.seenAt) / 1000 : 0 }],
    ),
    '',
  ].join('\n');
