import { getTranslations } from 'next-intl/server';

import { listGallery } from '@studio/db';

import { GalleryResults } from '@/components/gallery/gallery-results';
import { TypedPrompt } from '@/components/ui/typed-prompt';
import { requireViewer } from '@/lib/auth/viewer';
import { readDatabase } from '@/lib/data/database';

export const dynamic = 'force-dynamic';

type GalleryPageProps = {
  searchParams: Promise<{ q?: string | string[]; page?: string | string[] }>;
};

const GalleryPage = async ({ searchParams }: GalleryPageProps) => {
  await requireViewer();
  const t = await getTranslations('gallery');
  const params = await searchParams;
  const gallery = listGallery(readDatabase(), {
    query: typeof params.q === 'string' ? params.q : '',
    page: typeof params.page === 'string' ? Number(params.page) : 1,
  });
  return (
    <main id="content" className="mx-auto flex max-w-6xl flex-col gap-8 px-4 py-8 sm:px-8 sm:py-12">
      <TypedPrompt command="./studio --galerie" />
      <header className="flex flex-col gap-4">
        <h1 className="text-4xl leading-[0.95] font-semibold tracking-[-0.06em] lowercase sm:text-6xl">
          {t('title')}
        </h1>
        <p className="max-w-[70ch] text-sm text-muted">{t('description')}</p>
      </header>
      <GalleryResults gallery={gallery} />
    </main>
  );
};
export default GalleryPage;
