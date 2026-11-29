import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { REQUIRED_ROLES } from '@studio/contracts';
import { listUploads, unverifiedUploadKeys, uploadProblems } from '@studio/db';

import { UploadBoard } from '@/components/recordings/upload-board';
import { TypedPrompt } from '@/components/ui/typed-prompt';
import { env } from '@/env';
import { requireViewer } from '@/lib/auth/viewer';
import { writeDatabase } from '@/lib/data/database';
import { findRecording, parseRecordingId } from '@/lib/data/recordings';
import { readHead, statObject } from '@/lib/storage/objects';
import { verifyUpload } from '@/lib/uploads/hooks';

export const dynamic = 'force-dynamic';

type UploadPageProps = { params: Promise<{ id: string }> };

const storageConfigured = () =>
  Boolean(env.TUSD_URL && env.TUSD_HOOK_SECRET && env.S3_ENDPOINT && env.S3_BUCKET);

const UploadPage = async ({ params }: UploadPageProps) => {
  await requireViewer();
  const id = parseRecordingId((await params).id);
  const recording = id ? findRecording(id) : null;

  if (!id || !recording) {
    notFound();
  }

  if (recording.status !== 'DRAFT' && recording.status !== 'UPLOADING') {
    redirect(`/recordings/${id}`);
  }

  const db = writeDatabase();
  const configured = storageConfigured();

  // Parts whose post-finish hook could not reach storage are checked again here.
  if (configured) {
    for (const key of unverifiedUploadKeys(db, id)) {
      await verifyUpload({ db, readHead, statObject }, key);
    }
  }

  const t = await getTranslations('upload');

  return (
    <main
      id="content"
      className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-8 sm:px-8 sm:py-12"
    >
      <TypedPrompt command="./studio --nahrat" />
      <section className="flex flex-col gap-4">
        <Link href="/" className="w-fit text-xs text-azure hover:text-azure-bright">
          {t('back')}
        </Link>
        <h1 className="text-4xl leading-[0.95] font-semibold tracking-[-0.06em] lowercase sm:text-6xl">
          {recording.talkTitle}
        </h1>
        <p className="text-sm text-muted">{recording.speakerName}</p>
        <p className="max-w-[70ch] text-sm text-muted">{t('intro')}</p>
        {configured ? null : (
          <p className="max-w-[70ch] border border-amber px-4 py-3 text-sm text-amber">
            {t('notConfigured')}
          </p>
        )}
      </section>
      <UploadBoard
        recordingId={id}
        roles={[...REQUIRED_ROLES[recording.profile]]}
        uploads={listUploads(db, id)}
        problems={uploadProblems(db, id)}
        enabled={configured}
        maxBytes={env.MAX_UPLOAD_BYTES}
      />
    </main>
  );
};

export default UploadPage;
