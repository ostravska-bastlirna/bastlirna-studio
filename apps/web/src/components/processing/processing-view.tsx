'use client';

import { useEffect, useRef, useState } from 'react';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import type {
  ArtifactView,
  HighlightView,
  RecordingEventView,
  RecordingProgressView,
  StageProgressView,
  WorkerHealthView,
} from '@studio/db';

import { useRecordingStream } from '@/lib/api/use-recording-stream';
import { DeleteRecording } from '@/components/recordings/delete-recording';
import { BlockProgress } from '@/components/ui/block-progress';
import { StatusLed } from '@/components/ui/status-led';
import { TerminalWindow } from '@/components/ui/terminal-window';
import { TypedPrompt } from '@/components/ui/typed-prompt';

import { LogTail } from './log-tail';
import { OutputsList } from './outputs-list';
import { formatDuration, pipelineSeconds } from './pipeline-duration';
import { padState, PipelineTrace, type TraceStage } from './pipeline-trace';
import { RecordingActions } from './recording-actions';
import { ReelPicker } from './reel-picker';

type ProcessingViewProps = {
  initial: RecordingProgressView;
  initialEvents: RecordingEventView[];
  initialWorker: WorkerHealthView;
  outputs: ArtifactView[];
  highlights: HighlightView[];
  reelMode?: 'montage' | 'sections';
  reelCount?: number;
  reelDurationSeconds?: number | undefined;
};

const ACTIVE_STATUSES = new Set(['QUEUED', 'PROCESSING', 'RENDERING']);

const number = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 0 });
// Date-only values are UTC midnight; format them in UTC so server and browser agree.
const date = new Intl.DateTimeFormat('cs-CZ', {
  day: 'numeric',
  month: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

const elapsed = (from: string | null, now: number | null): string | null => {
  if (!from || now === null) {
    return null;
  }

  const total = Math.max(0, Math.floor((now - Date.parse(from)) / 1000));
  const minutes = Math.floor(total / 60);

  return minutes > 0 ? `${minutes} min ${total % 60} s` : `${total} s`;
};

/** Current time, only in the browser (null during SSR, so hydration never mismatches). */
const useNow = (active: boolean) => {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (!active) {
      return undefined;
    }

    const update = () => setNow(Date.now());
    const first = setTimeout(update, 0);
    const timer = setInterval(update, 1000);

    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active]);

  return now;
};

export const ProcessingView = ({
  initial,
  initialEvents,
  initialWorker,
  outputs,
  highlights,
  reelMode = 'sections',
  reelCount = 3,
  reelDurationSeconds,
}: ProcessingViewProps) => {
  const t = useTranslations();
  const { view, events, worker, status } = useRecordingStream(
    initial,
    initialEvents,
    initialWorker,
  );
  const router = useRouter();
  const lastStatus = useRef(view.status);

  // New outputs and actions depend on the status: reload server data when it changes.
  useEffect(() => {
    if (lastStatus.current !== view.status) {
      lastStatus.current = view.status;
      router.refresh();
    }
  }, [view.status, router]);
  const running = view.stages.find((stage) => stage.status === 'running') ?? null;
  const now = useNow(running !== null);
  const failed = view.stages.find((stage) => stage.status === 'failed') ?? null;
  const done = view.stages.filter((stage) => stage.status === 'succeeded').length;
  const stageLabel = (name: string) => t(`stage.${name}`);
  const totalSeconds = view.status === 'COMPLETED' ? pipelineSeconds(view.stages) : null;

  const trace: TraceStage[] = view.stages.map((stage) => {
    const state = padState(stage, view.status);

    return {
      key: stage.name,
      state,
      tag: t(`stageTag.${state === 'waiting' ? 'waiting' : stage.status}`),
      label: stageLabel(stage.name),
      stateLabel: t(`stageStatus.${stage.status}`),
      detail: state === 'running' ? elapsed(stage.startedAt, now) : null,
    };
  });

  const measured = (stage: StageProgressView) =>
    stage.progress
      ? {
          completed: stage.progress.completed,
          total: stage.progress.total,
          text: t(`processing.units.${stage.progress.unit}`, {
            completed: number.format(stage.progress.completed),
            total: number.format(stage.progress.total),
          }),
        }
      : undefined;

  const qualityReview =
    view.status === 'AWAITING_REVIEW' &&
    view.stages.some((stage) => stage.name === 'check' && stage.status === 'succeeded');
  const issues = events.filter((event) => event.level === 'warning' || event.level === 'error');
  const attention = view.status === 'AWAITING_REVIEW' || view.status === 'FAILED';

  // Why active work does not move: a silent worker always matters, a paused one only
  // while nothing runs (a running stage finishes; only new stages wait).
  const workerNotice = !ACTIVE_STATUSES.has(view.status)
    ? null
    : worker.state === 'silent' || worker.state === 'unknown'
      ? t(`processing.worker.${worker.state}`)
      : worker.state === 'paused' && !running
        ? t('processing.worker.paused', {
            reasons: worker.reasons
              .map((reason) => t(`processing.worker.reasons.${reason}`))
              .join(', '),
          })
        : null;

  return (
    <main
      id="content"
      className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-8 sm:px-8 sm:py-12"
    >
      <header className="flex flex-wrap items-center justify-between gap-4">
        <TypedPrompt command={t('app.prompt')} />
        <p className="flex items-center gap-2 text-xs text-muted" role="status">
          <StatusLed
            tone={status === 'live' ? 'azure' : 'amber'}
            blinking={status !== 'live'}
            label={t(`processing.${status}`)}
          />
          {t(`processing.${status === 'live' ? 'live' : status}`)}
        </p>
      </header>

      <section className="flex flex-col gap-4">
        <Link href="/" className="w-fit text-xs text-azure hover:text-azure-bright">
          {t('processing.back')}
        </Link>
        <h1 className="text-4xl leading-[0.95] font-semibold tracking-[-0.06em] lowercase sm:text-6xl">
          {view.talkTitle}
        </h1>
        <p className="text-sm text-muted">
          {view.speakerName}
          <br />
          {view.eventName},{' '}
          <span className="text-amber">{date.format(new Date(view.eventDate))}</span>
        </p>
        <p className={`flex items-center gap-3 text-sm ${attention ? 'text-amber' : 'text-azure'}`}>
          <span>[{t(`status.${view.status}`)}]</span>
          <span className="text-muted">
            {t('processing.steps', { done, total: view.stages.length })}
          </span>
          {totalSeconds !== null ? (
            <span className="text-muted">
              {t('processing.totalTime', { time: formatDuration(totalSeconds) })}
            </span>
          ) : null}
        </p>
        {view.status === 'AWAITING_REVIEW' ? (
          <p className="max-w-[70ch] border border-amber px-4 py-3 text-sm text-amber">
            {view.statusReason ?? t('processing.waitingForYou')}
          </p>
        ) : null}
        {qualityReview ? (
          <p className="max-w-[70ch] text-sm text-amber">{t('processing.qualityReview')}</p>
        ) : null}
        <RecordingActions recordingId={view.id} status={view.status} stages={view.stages} />
        <DeleteRecording recordingId={view.id} title={view.talkTitle} returnToList />
        {failed ? (
          <p className="max-w-[70ch] border border-amber px-4 py-3 text-sm text-amber">
            {t(
              failed.name === 'check' && failed.errorCode === 'check_failed'
                ? 'processing.failedQualityHint'
                : 'processing.failedHint',
              {
                stage: stageLabel(failed.name),
                code: failed.errorCode ?? '?',
              },
            )}
          </p>
        ) : null}
      </section>

      <div className="grid gap-10 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <div className="order-2 flex flex-col gap-4 lg:order-1">
          <h2 className="text-sm text-muted lowercase">{t('processing.pipeline')}</h2>
          <PipelineTrace stages={trace} title={t('processing.pipeline')} />
        </div>

        <div className="order-1 flex min-w-0 flex-col gap-8 lg:order-2">
          <section aria-live="polite" className="flex flex-col gap-4">
            {running ? (
              <h2 className="text-sm text-muted lowercase">{t('processing.current')}</h2>
            ) : null}
            {workerNotice ? (
              <p className="max-w-[70ch] border border-amber px-4 py-3 text-sm text-amber">
                {workerNotice}
              </p>
            ) : null}
            {running ? (
              <>
                <p className="text-2xl font-medium tracking-[-0.04em] text-azure lowercase sm:text-3xl">
                  {stageLabel(running.name)}
                </p>
                <BlockProgress label={stageLabel(running.name)} value={measured(running)} />
                <p className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
                  {running.progress ? null : <span>{t('processing.unmeasured')}</span>}
                  <span>
                    {t('processing.attempt', {
                      attempt: running.attempt,
                      max: running.maxAttempts,
                    })}
                  </span>
                </p>
              </>
            ) : workerNotice ? null : (
              <p className="text-sm text-muted">{t('processing.nothingRunning')}</p>
            )}
          </section>

          <ReelPicker
            recordingId={view.id}
            highlights={highlights}
            editable={view.status === 'AWAITING_REVIEW' && !qualityReview}
            revisionAllowed={qualityReview || ['COMPLETED', 'FAILED'].includes(view.status)}
            timelineAllowed={view.stages.some(
              (stage) => stage.name === 'previews' && stage.status === 'succeeded',
            )}
            reelMode={reelMode}
            reelCount={reelCount}
            reelDurationSeconds={reelDurationSeconds}
          />

          {view.status !== 'COMPLETED' ? (
            <TerminalWindow
              label={t('processing.log')}
              status={
                <span className={status === 'live' ? 'text-azure' : 'text-amber'}>
                  {t(`processing.${status}`)}
                </span>
              }
            >
              <LogTail events={events} empty={t('processing.logEmpty')} stageLabel={stageLabel} />
            </TerminalWindow>
          ) : null}

          <OutputsList recordingId={view.id} outputs={outputs} />
          {issues.length > 0 ? (
            <details className="border border-line p-4">
              <summary className="cursor-pointer text-xs text-muted">
                {t('processing.issueHistory')} ({issues.length})
              </summary>
              <div className="pt-4">
                <LogTail events={issues} empty={t('processing.logEmpty')} stageLabel={stageLabel} />
              </div>
            </details>
          ) : null}
        </div>
      </div>
    </main>
  );
};
