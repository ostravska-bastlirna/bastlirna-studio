import type { StageName } from '@studio/contracts';
import type { RecordingProgressView, WorkerHealthView } from '@studio/db';

/** One recording behind a bar segment: only what the link needs, never content. */
export type StatusItem = { id: string; title: string; stage: StageName | null };

export type StatusKind = 'failed' | 'waiting' | 'running' | 'review';

export type StatusSegment = { kind: StatusKind; items: StatusItem[] };

/**
 * Background of the bar: `active` while anything runs, waits or awaits review, `error`
 * for a failure, `critical` once the same stage failed again (after a retry).
 */
export type StatusTone = 'idle' | 'active' | 'error' | 'critical';

/**
 * What the top bar shows. `worker` is set only when it explains a wait: a paused,
 * silent or never-seen worker while recordings wait for a stage to start.
 */
export type StatusSummary = {
  tone: StatusTone;
  segments: StatusSegment[];
  worker: Pick<WorkerHealthView, 'state' | 'reasons'> | null;
};

// Most urgent first: the bar is short, so the order decides what stays visible.
const ORDER: readonly StatusKind[] = ['failed', 'waiting', 'running', 'review'];

const item = (recording: RecordingProgressView, stage: StageName | null): StatusItem => ({
  id: recording.id,
  title: recording.talkTitle,
  stage,
});

const kindOf = (
  recording: RecordingProgressView,
): { kind: StatusKind; stage: StageName | null } | null => {
  const running = recording.stages.find((stage) => stage.status === 'running');

  switch (recording.status) {
    case 'FAILED': {
      // The failed stage, not the pending ones after it, is what needs attention.
      const failed = recording.stages.find((stage) => stage.status === 'failed');

      return { kind: 'failed', stage: failed?.name ?? null };
    }
    case 'AWAITING_REVIEW':
      return { kind: 'review', stage: null };
    case 'QUEUED':
    case 'PROCESSING':
    case 'RENDERING':
      // A paused worker stops new admissions only, so a running stage keeps running.
      // Without one, the recording waits: behind the worker, the scheduler or other work.
      return running ? { kind: 'running', stage: running.name } : { kind: 'waiting', stage: null };
    default:
      return null;
  }
};

export const summarizeStatus = (
  recordings: RecordingProgressView[],
  worker: WorkerHealthView,
  /** Final failures of the failed stage, by recording ID. */
  failures: Readonly<Record<string, number>> = {},
): StatusSummary => {
  const workerBlocks = worker.state !== 'ready';
  const groups = new Map<StatusKind, StatusItem[]>();

  for (const recording of recordings) {
    const result = kindOf(recording);

    if (result) {
      groups.set(result.kind, [...(groups.get(result.kind) ?? []), item(recording, result.stage)]);
    }
  }

  const waiting = groups.get('waiting')?.length ?? 0;
  const failed = groups.get('failed') ?? [];
  const tone: StatusTone = failed.some((entry) => (failures[entry.id] ?? 1) >= 2)
    ? 'critical'
    : failed.length > 0
      ? 'error'
      : groups.size > 0
        ? 'active'
        : 'idle';

  return {
    tone,
    segments: ORDER.flatMap((kind) => {
      const items = groups.get(kind);

      return items ? [{ kind, items }] : [];
    }),
    worker: workerBlocks && waiting > 0 ? { state: worker.state, reasons: worker.reasons } : null,
  };
};
