import { getTranslations } from 'next-intl/server';

const NotFound = async () => {
  const t = await getTranslations('errors');

  return (
    <main id="content" className="mx-auto max-w-6xl px-4 py-12 sm:px-8">
      <p className="text-sm text-amber">[404] {t('notFound')}</p>
    </main>
  );
};

export default NotFound;
