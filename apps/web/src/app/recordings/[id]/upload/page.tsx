import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';

import { REQUIRED_ROLES } from '@studio/contracts';
import { listUploads, unverifiedUploadKeys, uploadProblems } from '@studio/db';

import { DeleteRecording } from '@/components/recordings/delete-recording';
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

  const roles = [...REQUIRED_ROLES[recording.profile]];

  return (
    <main
      id="content"
      className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-5 sm:gap-10 sm:px-8 sm:py-12"
    >
      <div className="hidden sm:block">
        <TypedPrompt command="./studio --nahrat" />
      </div>
      <section className="flex flex-col gap-2 sm:gap-4">
        <Link href="/" className="w-fit text-xs text-azure hover:text-azure-bright">
          {t('back')}
        </Link>
        <h1 className="text-3xl leading-[0.95] font-semibold tracking-[-0.06em] lowercase sm:text-6xl">
          {recording.talkTitle}
        </h1>
        <p className="text-sm text-muted">{recording.speakerName}</p>
        <p className="hidden max-w-[70ch] text-sm text-muted sm:block">{t('intro')}</p>
        {/* On a phone the explanations fold away so the file pickers fit on one screen. */}
        <details className="group text-sm text-muted sm:hidden">
          <summary className="flex min-h-11 w-fit cursor-pointer list-none items-center text-xs text-azure [&::-webkit-details-marker]:hidden">
            {t('info.toggle')}
          </summary>
          <div className="flex flex-col gap-2 border-l border-line pl-3">
            <p>{t('intro')}</p>
            <p>{t('parts')}</p>
            <ul className="flex flex-col gap-1">
              {roles.map((role) => (
                <li key={role}>
                  {t('info.formats', { role: t(`roles.${role}`), hint: t(`roleHints.${role}`) })}
                </li>
              ))}
            </ul>
          </div>
        </details>
        {configured ? null : (
          <p className="max-w-[70ch] border border-amber px-4 py-3 text-sm text-amber">
            {t('notConfigured')}
          </p>
        )}
      </section>
      <DeleteRecording recordingId={id} title={recording.talkTitle} returnToList />
      <UploadBoard
        recordingId={id}
        roles={roles}
        uploads={listUploads(db, id)}
        problems={uploadProblems(db, id)}
        enabled={configured}
        maxBytes={env.MAX_UPLOAD_BYTES}
      />
    </main>
  );
};

export default UploadPage;
