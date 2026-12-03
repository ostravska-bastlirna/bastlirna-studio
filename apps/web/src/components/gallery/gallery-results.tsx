import { useTranslations } from 'next-intl';
import Link from 'next/link';

import type { GalleryView } from '@studio/db';

import { OutputsList } from '@/components/processing/outputs-list';
import { Button } from '@/components/ui/button';

export const GalleryResults = ({ gallery }: { gallery: GalleryView }) => {
  const t = useTranslations('gallery');
  const pageHref = (page: number) =>
    `/gallery?${new URLSearchParams({ ...(gallery.query ? { q: gallery.query } : {}), page: String(page) })}`;
  return (
    <>
      <form action="/gallery" method="get" className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-1 flex-col gap-2 text-xs text-muted">
          {t('searchLabel')}
          <input
            type="search"
            name="q"
            maxLength={200}
            defaultValue={gallery.query}
            placeholder={t('searchPlaceholder')}
            className="w-full border border-line bg-surface px-3 py-3 text-sm text-ink"
          />
        </label>
        <Button type="submit" tone="quiet" className="min-h-11">
          {t('search')}
        </Button>
        {gallery.query ? (
          <Link href="/gallery" className="py-3 text-xs text-azure underline">
            {t('clear')}
          </Link>
        ) : null}
      </form>
      <p className="text-xs text-muted">{t('count', { count: gallery.total })}</p>
      {gallery.recordings.length === 0 ? (
        <p className="max-w-[65ch] border-y border-line py-8 text-sm text-muted">
          {gallery.query ? t('noResults') : t('empty')}
        </p>
      ) : (
        <div className="flex flex-col gap-12">
          {gallery.recordings.map((recording) => (
            <article
              key={recording.id}
              className="flex min-w-0 flex-col gap-5 border-t border-line pt-6"
              aria-labelledby={`gallery-${recording.id}`}
            >
              <header className="flex flex-col gap-2">
                <h2
                  id={`gallery-${recording.id}`}
                  className="text-2xl font-medium tracking-[-0.04em] lowercase sm:text-3xl"
                >
                  <Link href={`/recordings/${recording.id}`} className="hover:text-azure">
                    {recording.title}
                  </Link>
                </h2>
                <p className="text-sm text-muted">
                  {recording.speaker}
                  <br />
                  {recording.eventName},{' '}
                  {new Intl.DateTimeFormat('cs-CZ', {
                    day: 'numeric',
                    month: 'numeric',
                    year: 'numeric',
                    timeZone: 'UTC',
                  }).format(new Date(recording.eventDate))}
                </p>
                <Link
                  href={`/recordings/${recording.id}`}
                  className="w-fit text-xs text-azure underline underline-offset-4"
                >
                  {t('detail')}
                </Link>
              </header>
              <OutputsList recordingId={recording.id} outputs={recording.outputs} compact />
            </article>
          ))}
        </div>
      )}
      {gallery.total > 0 ? (
        <nav
          aria-label={t('pagination')}
          className="flex items-center justify-between gap-4 border-t border-line pt-5 text-sm"
        >
          {gallery.page > 1 ? (
            <Link href={pageHref(gallery.page - 1)} className="py-2 text-azure underline">
              {t('previous')}
            </Link>
          ) : (
            <span aria-disabled="true" className="text-muted">
              {t('previous')}
            </span>
          )}
          <span className="text-xs text-muted">
            {t('page', { page: gallery.page, pages: gallery.pages })}
          </span>
          {gallery.page < gallery.pages ? (
            <Link href={pageHref(gallery.page + 1)} className="py-2 text-azure underline">
              {t('next')}
            </Link>
          ) : (
            <span aria-disabled="true" className="text-muted">
              {t('next')}
            </span>
          )}
        </nav>
      ) : null}
    </>
  );
};
