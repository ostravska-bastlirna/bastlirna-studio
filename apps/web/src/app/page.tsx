import { getTranslations } from 'next-intl/server';
import Link from 'next/link';

import { StudioOverviewPanel } from '@/components/recordings/studio-overview';
import { loadOverview } from '@/lib/data/overview';
import { DeleteRecording } from '@/components/recordings/delete-recording';
import { TypedPrompt } from '@/components/ui/typed-prompt';
import { requireViewer } from '@/lib/auth/viewer';
import { listRecordings } from '@/lib/data/recordings';

export const dynamic = 'force-dynamic';
const DashboardPage = async () => {
  await requireViewer();
  const t = await getTranslations();
  const recordings = listRecordings();
  const overview = await loadOverview();

  return (
    <main
      id="content"
      className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-8 sm:px-8 sm:py-12"
    >
      <TypedPrompt command={t('app.prompt')} />
      <div className="flex flex-wrap items-end justify-between gap-6">
        <h1 className="text-4xl leading-[0.95] font-semibold tracking-[-0.06em] lowercase sm:text-6xl">
          {t('dashboard.title')}
        </h1>
        <Link
          href="/recordings/new"
          className="bg-azure px-5 py-3 text-sm font-medium text-ground hover:bg-azure-bright"
        >
          {t('dashboard.new')}
        </Link>
      </div>
      <StudioOverviewPanel overview={overview} />
      <h2 className="text-lg lowercase">{t('dashboard.recordings')}</h2>
      {recordings.length === 0 ? (
        <p className="text-sm text-muted">{t('dashboard.empty')}</p>
      ) : (
        <ul className="flex flex-col border-t border-line">
          {recordings.map((recording) => (
            <li
              key={recording.id}
              className="flex flex-wrap items-center gap-x-4 border-b border-line"
            >
              <Link
                href={`/recordings/${recording.id}`}
                className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-2 py-4 hover:text-azure"
              >
                <span className="text-lg lowercase">{recording.talkTitle}</span>
                <span
                  className={`text-xs ${recording.status === 'AWAITING_REVIEW' || recording.status === 'FAILED' ? 'text-amber' : 'text-muted'}`}
                >
                  [{t(`status.${recording.status}`)}]
                </span>
              </Link>
              <details className="relative">
                <summary
                  aria-label={t('dashboard.actions')}
                  className="flex size-11 cursor-pointer list-none items-center justify-center text-xl text-muted hover:text-azure [&::-webkit-details-marker]:hidden"
                >
                  <span aria-hidden="true">⋯</span>
                </summary>
                <div className="absolute right-0 z-10 min-w-max border border-line bg-ground p-2">
                  <DeleteRecording recordingId={recording.id} title={recording.talkTitle} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
};

export default DashboardPage;
