import { getTranslations } from 'next-intl/server';
import Link from 'next/link';

import { NewRecordingForm } from '@/components/recordings/new-recording-form';
import { TypedPrompt } from '@/components/ui/typed-prompt';
import { requireViewer } from '@/lib/auth/viewer';

const NewRecordingPage = async () => {
  await requireViewer();
  const t = await getTranslations();

  return (
    <main
      id="content"
      className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-8 sm:px-8 sm:py-12"
    >
      <TypedPrompt command="./studio --nova" />
      <section className="flex flex-col gap-4">
        <Link href="/" className="w-fit text-xs text-azure hover:text-azure-bright">
          {t('newRecording.back')}
        </Link>
        <h1 className="text-4xl leading-[0.95] font-semibold tracking-[-0.06em] lowercase sm:text-6xl">
          {t('newRecording.title')}
        </h1>
        <p className="max-w-[70ch] text-sm text-muted">{t('newRecording.intro')}</p>
      </section>
      <NewRecordingForm />
    </main>
  );
};

export default NewRecordingPage;
