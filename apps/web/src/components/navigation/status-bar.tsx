'use client';

import { useEffect, useState } from 'react';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import type { StatusKind, StatusSegment, StatusSummary, StatusTone } from '@/lib/status/summary';

const POLL_MS = 5000;

// Amber only for what needs attention; running work stays azure. Tags carry the meaning.
const TAG_TONE: Record<StatusKind, string> = {
  failed: 'text-amber',
  waiting: 'text-amber',
  running: 'text-azure',
  review: 'text-amber',
};

// The whole bar takes the colour of the most serious state; text then turns dark for
// contrast and the tags still carry the meaning (never colour alone).
const BAR_TONE: Record<StatusTone, string> = {
  idle: 'bg-surface border-line',
  active: 'bg-azure border-azure text-ground',
  error: 'bg-amber border-amber text-ground',
  critical: 'bg-alarm border-alarm text-ground',
};

export type StatusBarState =
  { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; summary: StatusSummary };

const Segment = ({
  segment,
  worker,
  primary,
  tinted,
}: {
  segment: StatusSegment;
  worker: StatusSummary['worker'];
  primary: boolean;
  tinted: boolean;
}) => {
  const t = useTranslations('statusBar');
  const stageT = useTranslations('stage');
  const [first] = segment.items;
  const single = segment.items.length === 1 && first;

  const workerNote =
    segment.kind === 'waiting' && worker
      ? worker.state === 'paused'
        ? t('worker.paused', {
            reasons: worker.reasons.map((reason) => t(`reasons.${reason}`)).join(', '),
          })
        : t(`worker.${worker.state === 'silent' ? 'silent' : 'unknown'}`)
      : null;

  const tag = tinted ? 'font-semibold' : TAG_TONE[segment.kind];
  const quiet = tinted ? 'text-ground/75' : 'text-muted';
  const link = tinted
    ? 'text-ground underline decoration-ground/50 underline-offset-4 hover:decoration-ground'
    : 'text-ink underline decoration-line underline-offset-4 hover:text-azure hover:decoration-azure';

  return (
    // Only the most urgent segment is shown in full on a phone; it takes the free width.
    <li
      className={`min-w-0 items-baseline gap-2 overflow-hidden whitespace-nowrap ${primary ? 'flex flex-1 sm:flex-initial' : 'hidden sm:flex'}`}
    >
      <span className={`shrink-0 ${tag}`}>{t(`tags.${segment.kind}`)}</span>
      <span className={`shrink-0 ${quiet}`}>{t(`kinds.${segment.kind}`)}:</span>
      {single ? (
        <Link href={`/recordings/${first.id}`} className={`min-w-[6ch] truncate ${link}`}>
          {first.title}
        </Link>
      ) : (
        <Link href="/" className={`shrink-0 ${link}`}>
          {t('count', { count: segment.items.length })}
        </Link>
      )}
      {single && first.stage ? (
        <span className={`hidden shrink-0 sm:inline ${quiet}`}>({stageT(first.stage)})</span>
      ) : null}
      {workerNote ? <span className={`min-w-0 truncate ${quiet}`}>· {workerNote}</span> : null}
    </li>
  );
};

/** One slim line: the most urgent state first, so on a phone that is what stays visible. */
export const StatusBarView = ({ state }: { state: StatusBarState }) => {
  const t = useTranslations('statusBar');
  const tone = state.status === 'ready' ? state.summary.tone : 'idle';
  const tinted = tone !== 'idle';

  return (
    <div
      role="status"
      aria-label={t('label')}
      data-tone={tone}
      className={`sticky top-0 z-30 border-b pt-[env(safe-area-inset-top)] text-xs ${BAR_TONE[tone]}`}
    >
      <div className="mx-auto flex h-7 max-w-6xl items-center overflow-hidden px-4 sm:px-8">
        {state.status === 'ready' && state.summary.segments.length > 0 ? (
          <ul className="flex min-w-0 flex-1 items-baseline gap-x-6 overflow-hidden">
            {state.summary.segments.map((segment, index) => (
              <Segment
                key={segment.kind}
                segment={segment}
                worker={state.summary.worker}
                primary={index === 0}
                tinted={tinted}
              />
            ))}
            {state.summary.segments.length > 1 ? (
              <li className="shrink-0 sm:hidden">
                <Link
                  href="/"
                  aria-label={t('more')}
                  className={`flex gap-1 ${tinted ? 'font-semibold' : 'hover:text-azure-bright'}`}
                >
                  {state.summary.segments.slice(1).map((segment) => (
                    <span
                      key={segment.kind}
                      className={tinted ? undefined : TAG_TONE[segment.kind]}
                    >
                      {t(`tags.${segment.kind}`)}
                    </span>
                  ))}
                </Link>
              </li>
            ) : null}
          </ul>
        ) : (
          <p className="truncate text-muted">
            {state.status === 'ready' ? t('idle') : t(state.status)}
          </p>
        )}
      </div>
      {state.status === 'ready' && state.summary.history?.length ? (
        <details className="border-t border-line bg-surface px-4 py-1 text-muted sm:px-8">
          <summary className="mx-auto max-w-6xl cursor-pointer">{t('history')}</summary>
          <ul className="mx-auto max-w-6xl space-y-1 py-2">
            {state.summary.history.map((entry) => (
              <li key={entry.id}>
                <Link href={`/recordings/${entry.id}`} className="underline hover:text-azure">
                  [chyba] {entry.title}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
};

/** Polls the summary while the page is visible; renders in the browser only. */
export const StatusBar = () => {
  const pathname = usePathname();
  const [state, setState] = useState<StatusBarState>({ status: 'loading' });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    const load = async () => {
      clearTimeout(timer);
      controller?.abort();
      controller = new AbortController();

      try {
        const recordingId = /^\/recordings\/([0-9A-HJKMNP-TV-Z]{26})(?:\/|$)/.exec(pathname)?.[1];
        const response = await fetch(
          recordingId ? `/api/status?recordingId=${recordingId}` : '/api/status',
          { cache: 'no-store', signal: controller.signal },
        );

        if (!response.ok) {
          throw new Error(`status ${response.status}`);
        }

        setState({ status: 'ready', summary: (await response.json()) as StatusSummary });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          return;
        }

        setState({ status: 'unavailable' });
      }

      if (document.visibilityState === 'visible') {
        timer = setTimeout(() => void load(), POLL_MS);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void load();
      } else {
        clearTimeout(timer);
      }
    };

    void load();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [pathname]);

  return <StatusBarView state={state} />;
};
