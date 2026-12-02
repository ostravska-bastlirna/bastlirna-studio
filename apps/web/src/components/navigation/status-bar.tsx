'use client';

import { useEffect, useState } from 'react';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import type { StatusKind, StatusSegment, StatusSummary } from '@/lib/status/summary';

const POLL_MS = 5000;

// Amber only for what needs attention; running work stays azure. Tags carry the meaning.
const TAG_TONE: Record<StatusKind, string> = {
  failed: 'text-amber',
  waiting: 'text-amber',
  running: 'text-azure',
  review: 'text-amber',
};

export type StatusBarState =
  { status: 'loading' } | { status: 'unavailable' } | { status: 'ready'; summary: StatusSummary };

const Segment = ({
  segment,
  worker,
  primary,
}: {
  segment: StatusSegment;
  worker: StatusSummary['worker'];
  primary: boolean;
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

  return (
    // Only the most urgent segment is shown in full on a phone; it takes the free width.
    <li
      className={`min-w-0 items-baseline gap-2 overflow-hidden whitespace-nowrap ${primary ? 'flex flex-1 sm:flex-initial' : 'hidden sm:flex'}`}
    >
      <span className={`shrink-0 ${TAG_TONE[segment.kind]}`}>{t(`tags.${segment.kind}`)}</span>
      <span className="shrink-0 text-muted">{t(`kinds.${segment.kind}`)}:</span>
      {single ? (
        <Link
          href={`/recordings/${first.id}`}
          className="min-w-[6ch] truncate text-ink underline decoration-line underline-offset-4 hover:text-azure hover:decoration-azure"
        >
          {first.title}
        </Link>
      ) : (
        <Link
          href="/"
          className="shrink-0 text-ink underline decoration-line underline-offset-4 hover:text-azure hover:decoration-azure"
        >
          {t('count', { count: segment.items.length })}
        </Link>
      )}
      {single && first.stage ? (
        <span className="hidden shrink-0 text-muted sm:inline">({stageT(first.stage)})</span>
      ) : null}
      {workerNote ? <span className="min-w-0 truncate text-muted">· {workerNote}</span> : null}
    </li>
  );
};

/** One slim line: the most urgent state first, so on a phone that is what stays visible. */
export const StatusBarView = ({ state }: { state: StatusBarState }) => {
  const t = useTranslations('statusBar');

  return (
    <div
      role="status"
      aria-label={t('label')}
      className="sticky top-0 z-30 border-b border-line bg-surface pt-[env(safe-area-inset-top)] text-xs"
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
              />
            ))}
            {state.summary.segments.length > 1 ? (
              <li className="shrink-0 sm:hidden">
                <Link
                  href="/"
                  aria-label={t('more')}
                  className="flex gap-1 hover:text-azure-bright"
                >
                  {state.summary.segments.slice(1).map((segment) => (
                    <span key={segment.kind} className={TAG_TONE[segment.kind]}>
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
        const response = await fetch('/api/status', {
          cache: 'no-store',
          signal: controller.signal,
        });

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
