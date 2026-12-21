import type { RecordingStatus } from '@studio/contracts';
import type { StageProgressView } from '@studio/db';

export type PadState = 'done' | 'running' | 'waiting' | 'failed' | 'pending' | 'cancelled';

export const padState = (stage: StageProgressView, recording: RecordingStatus): PadState => {
  if (stage.status === 'succeeded') {
    return 'done';
  }

  if (stage.status === 'running') {
    return 'running';
  }

  if (stage.status === 'failed') {
    return 'failed';
  }

  if (stage.status === 'cancelled') {
    return 'cancelled';
  }

  if (stage.name === 'review' && recording === 'AWAITING_REVIEW') {
    return 'waiting';
  }

  return 'pending';
};

const PAD: Record<PadState, string> = {
  done: 'bg-azure border-azure',
  running: 'border-azure bg-ground',
  waiting: 'border-amber bg-amber',
  failed: 'border-amber bg-ground',
  pending: 'border-line bg-ground',
  cancelled: 'border-line bg-line',
};

const TEXT: Record<PadState, string> = {
  done: 'text-ink',
  running: 'text-azure',
  waiting: 'text-amber',
  failed: 'text-amber',
  pending: 'text-muted',
  cancelled: 'text-muted line-through',
};

export type TraceStage = {
  key: string;
  state: PadState;
  tag: string;
  label: string;
  stateLabel: string;
  detail: string | null;
};

type PipelineTraceProps = { stages: TraceStage[]; title: string };

const ROW = 40; // px per stage; the signal travels in whole rows

/**
 * The pipeline as a circuit trace: stages are pads, finished segments are lit, and a
 * signal jumps along the trace to the stage that is running now (brand manual: "signál
 * po spoji", step animations only).
 */
export const PipelineTrace = ({ stages, title }: PipelineTraceProps) => {
  const active = stages.findIndex(
    (stage) => stage.state === 'running' || stage.state === 'waiting',
  );
  const lit = active === -1 ? stages.filter((stage) => stage.state === 'done').length - 1 : active;

  return (
    <section aria-label={title} className="relative">
      <div aria-hidden className="absolute top-5 bottom-5 left-[7px] w-0.5 bg-line" />
      {lit > 0 ? (
        <div
          aria-hidden
          className="absolute top-5 left-[7px] w-0.5 bg-azure"
          style={{ height: lit * ROW }}
        />
      ) : null}
      {active > 0 ? (
        <div
          aria-hidden
          className="absolute top-5 left-[6px] h-3 w-1 bg-azure-bright"
          style={
            {
              animation: `trace-signal 1.8s steps(${active * 2}, end) infinite`,
              '--trace-distance': `${active * ROW}px`,
            } as React.CSSProperties
          }
        />
      ) : null}
      <ol className="relative">
        {stages.map((stage) => (
          <li
            key={stage.key}
            className="flex h-10 items-center gap-4"
            aria-current={stage.state === 'running' ? 'step' : undefined}
          >
            <span
              aria-hidden
              className={`relative z-10 flex size-4 shrink-0 items-center justify-center border ${PAD[stage.state]}`}
            >
              {stage.state === 'running' ? (
                <span className="size-1.5 animate-led bg-azure" />
              ) : (
                <span className="text-[10px] leading-none">
                  {{ done: '✓', failed: '!', cancelled: '×', waiting: 'Ⅱ', pending: '·' }[stage.state]}
                </span>
              )}
            </span>
            <span className={`w-16 shrink-0 text-xs ${TEXT[stage.state]}`}>{stage.tag}</span>
            <span className={`min-w-0 flex-1 truncate text-sm ${TEXT[stage.state]}`}>
              {stage.label}
              <span className="sr-only">: {stage.stateLabel}</span>
            </span>
            {stage.detail ? (
              <span className="hidden text-xs text-muted sm:inline">{stage.detail}</span>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
};
