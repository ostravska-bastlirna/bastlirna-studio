import { useTranslations } from 'next-intl';
import Link from 'next/link';

import type { StudioOverview } from '@studio/db';

import type { DiskUsage } from '@/lib/storage/disk';

import { OverviewRefresh } from './overview-refresh';

const bytes = (value: number) => {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const unit = Math.min(
    units.length - 1,
    Math.max(0, Math.floor(Math.log(Math.max(1, value)) / Math.log(1024))),
  );
  return `${new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 1 }).format(value / 1024 ** unit)} ${units[unit]}`;
};

export const StudioOverviewPanel = ({
  overview,
}: {
  overview: StudioOverview & { disk: DiskUsage };
}) => {
  const t = useTranslations('overview');
  const reasonT = useTranslations('statusBar.reasons');
  const { disk, storage, recordings, worker } = overview;
  const percent = disk
    ? Math.floor(((disk.usedBytes + disk.reservedBytes) / disk.totalBytes) * 1000) / 10
    : null;
  const active = recordings.PROCESSING + recordings.RENDERING;
  const counts = [
    ['active', active],
    ['queued', recordings.QUEUED],
    ['review', recordings.AWAITING_REVIEW],
    ['completed', recordings.COMPLETED],
    ['failed', recordings.FAILED],
    ['total', Object.values(recordings).reduce((sum, count) => sum + count, 0)],
  ] as const;
  return (
    <section
      aria-labelledby="overview-title"
      className="flex flex-col gap-5 border-y border-line py-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 id="overview-title" className="text-sm text-muted">
          {t('title')}
        </h2>
        <div className="flex items-center gap-4">
          <span className="text-xs text-muted">{t('automatic')}</span>
          <OverviewRefresh />
        </div>
      </div>
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <p className="text-xs text-muted">{t('disk')}</p>
          {disk ? (
            <>
              <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-3xl font-semibold tracking-[-0.04em] text-azure sm:text-4xl">
                  {bytes(disk.availableBytes)}
                </span>
                <span className="text-sm text-muted">{t('available')}</span>
              </p>
              <div
                role="meter"
                aria-label={t('disk')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent ?? 0}
                aria-valuetext={t('diskUsage', {
                  used: bytes(disk.usedBytes),
                  total: bytes(disk.totalBytes),
                  percent: percent ?? 0,
                })}
                className="h-3 w-full bg-line/40"
              >
                <div className="h-full bg-azure" style={{ width: `${percent}%` }} />
              </div>
              <dl className="flex flex-wrap gap-x-6 gap-y-2 text-xs">
                <div>
                  <dt className="text-muted">{t('used')}</dt>
                  <dd>{bytes(disk.usedBytes)}</dd>
                </div>
                <div>
                  <dt className="text-muted">{t('capacity')}</dt>
                  <dd>{bytes(disk.totalBytes)}</dd>
                </div>
                {disk.reservedBytes > 0 ? (
                  <div>
                    <dt className="text-muted">{t('reserved')}</dt>
                    <dd>{bytes(disk.reservedBytes)}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="text-muted">{t('occupied')}</dt>
                  <dd>
                    {new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 1 }).format(
                      percent ?? 0,
                    )}{' '}
                    %
                  </dd>
                </div>
              </dl>
            </>
          ) : (
            <p className="text-sm text-amber">{t('diskUnavailable')}</p>
          )}
          <p className="max-w-[70ch] text-xs text-muted">{t('diskHint')}</p>
        </div>
        <div className="flex flex-col gap-5">
          <dl className="grid grid-cols-3 gap-x-4 gap-y-5">
            {counts.map(([key, count]) => (
              <div key={key}>
                <dt className="text-xs text-muted">{t(key)}</dt>
                <dd
                  className={`mt-1 text-2xl ${key === 'review' && count > 0 ? 'text-amber' : 'text-ink'}`}
                >
                  {count}
                </dd>
              </div>
            ))}
          </dl>
          <div className="border-t border-line pt-3 text-xs">
            <p className={worker.state === 'ready' ? 'text-azure' : 'text-amber'}>
              {t(`worker.${worker.state}`)}
            </p>
            {worker.reasons.length > 0 ? (
              <p className="mt-1 text-muted">
                {worker.reasons.map((reason) => reasonT(reason)).join(', ')}
              </p>
            ) : null}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-end justify-between gap-5 border-t border-line pt-5">
        <dl className="grid grid-cols-2 gap-x-8 gap-y-3 text-sm sm:grid-cols-4">
          {(
            [
              ['stored', storage.totalBytes],
              ['originals', storage.originalBytes],
              ['outputs', storage.outputBytes],
              ['previews', storage.previewBytes],
            ] as const
          ).map(([key, value]) => (
            <div key={key}>
              <dt className="text-xs text-muted">{t(key)}</dt>
              <dd className="mt-1">{bytes(value)}</dd>
            </div>
          ))}
        </dl>
        <Link href="/gallery" className="text-sm text-azure underline underline-offset-4">
          {t('gallery')}
        </Link>
      </div>
      <p className="max-w-[80ch] text-xs text-muted">
        {t('storageHint', { count: storage.artifactCount })}
      </p>
    </section>
  );
};
