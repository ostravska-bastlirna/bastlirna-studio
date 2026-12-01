'use client';

import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { summarizeUploads } from './upload-summary';
import { useAllUploads } from './upload-store';

/** Header link back to running or failed uploads while the organizer is on another page. */
export const UploadIndicator = () => {
  const t = useTranslations('upload');
  const pathname = usePathname();
  const summary = summarizeUploads(useAllUploads());

  if (!summary) {
    return null;
  }

  const href = `/recordings/${summary.recordingId}/upload`;

  if (pathname === href) {
    return null;
  }

  return (
    <Link
      href={href}
      className={`flex min-h-11 items-center gap-2 text-xs hover:text-azure-bright ${
        summary.failed ? 'text-amber' : 'text-azure'
      }`}
    >
      <span aria-hidden>{summary.failed ? t('tags.failed') : t('tags.uploading')}</span>
      <span>
        {summary.failed
          ? t('indicator.failed')
          : t('indicator.running', { percent: summary.percent })}
      </span>
    </Link>
  );
};
