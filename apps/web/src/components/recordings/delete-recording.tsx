'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';

import { deleteAction } from '@/app/recordings/[id]/actions';
import { Button } from '@/components/ui/button';
import { stopRecordingUploads } from './upload-store';

type DeleteRecordingProps = { recordingId: string; title: string; returnToList?: boolean };

export const DeleteRecording = ({
  recordingId,
  title,
  returnToList = false,
}: DeleteRecordingProps) => {
  const t = useTranslations();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const hintId = useId();
  const [pending, start] = useTransition();
  const [failed, setFailed] = useState(false);

  const remove = () =>
    start(async () => {
      setFailed(false);
      try {
        const result = await deleteAction(recordingId);
        if (result) {
          setFailed(true);
          return;
        }

        await stopRecordingUploads(recordingId);
        dialog.current?.close();
        if (returnToList) {
          router.push('/');
        }

        router.refresh();
      } catch {
        setFailed(true);
      }
    });

  return (
    <>
      <Button
        tone="quiet"
        aria-haspopup="dialog"
        disabled={pending}
        onClick={() => {
          setFailed(false);
          dialog.current?.showModal();
        }}
      >
        {t('deletion.button')}
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        aria-describedby={hintId}
        aria-busy={pending}
        onCancel={(event) => {
          if (pending) {
            event.preventDefault();
          }
        }}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] border border-amber bg-ground p-0 text-ink backdrop:bg-ground/80"
      >
        <div className="flex flex-col gap-4 p-4">
          <h2 id={titleId} className="text-base font-medium">
            {t('deletion.title')}
          </h2>
          <p className="text-sm break-words">{title}</p>
          <p id={hintId} className="text-sm text-muted">
            {t('deletion.hint')}
          </p>
          {failed ? (
            <p role="alert" className="text-sm text-amber">
              [chyba] {t('deletion.error')}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-3">
            <Button
              tone="quiet"
              autoFocus
              disabled={pending}
              onClick={() => dialog.current?.close()}
            >
              {t('deletion.cancel')}
            </Button>
            <Button
              tone="quiet"
              className="border-amber text-amber hover:border-amber hover:text-ink"
              disabled={pending}
              onClick={remove}
            >
              {pending ? t('deletion.working') : t('deletion.confirm')}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
};
