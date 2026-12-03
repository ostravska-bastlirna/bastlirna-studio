'use client';

import { useState, useTransition } from 'react';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';

import type { RecordingStatus } from '@studio/contracts';

import {
  type ActionResult,
  approveAction,
  acceptQualityAction,
  cancelAction,
  rerunFromAction,
  retryAction,
} from '@/app/recordings/[id]/actions';
import { Button } from '@/components/ui/button';

import { type RerunStage, RerunFromStage } from './rerun-from-stage';

const CANCELLABLE: RecordingStatus[] = ['QUEUED', 'PROCESSING', 'AWAITING_REVIEW', 'RENDERING'];

type RecordingActionsProps = {
  recordingId: string;
  status: RecordingStatus;
  stages: (RerunStage & { errorCode?: string | null })[];
};

/** Approve, retry, rerun and cancel; cancelling asks for confirmation on the page itself. */
export const RecordingActions = ({ recordingId, status, stages }: RecordingActionsProps) => {
  const t = useTranslations('actions');
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = (action: (id: string) => Promise<ActionResult>) =>
    start(async () => {
      const result = await action(recordingId);

      setError(result ? t(`errors.${result.error}`) : null);
      setConfirming(false);
      router.refresh();
    });

  const canAcceptQuality =
    status === 'FAILED' &&
    stages.some(
      (stage) =>
        stage.name === 'check' && stage.status === 'failed' && stage.errorCode === 'check_failed',
    );
  const canCancel = CANCELLABLE.includes(status);

  if (status !== 'AWAITING_REVIEW' && status !== 'FAILED' && !canCancel) {
    return null;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {status === 'AWAITING_REVIEW' ? (
          <Button disabled={pending} onClick={() => act(approveAction)}>
            {pending ? t('working') : t('approve')}
          </Button>
        ) : null}
        {canAcceptQuality ? (
          <Button disabled={pending} onClick={() => act(acceptQualityAction)}>
            {pending ? t('working') : t('acceptQuality')}
          </Button>
        ) : null}
        {status === 'FAILED' ? (
          <Button disabled={pending} onClick={() => act(retryAction)}>
            {pending ? t('working') : t('retry')}
          </Button>
        ) : null}
        {canCancel && !confirming ? (
          <Button tone="quiet" disabled={pending} onClick={() => setConfirming(true)}>
            {t('cancel')}
          </Button>
        ) : null}
      </div>
      {status === 'AWAITING_REVIEW' ? (
        <p className="text-xs text-muted">{t('approveHint')}</p>
      ) : null}
      {canAcceptQuality ? (
        <p className="max-w-[70ch] text-xs text-amber">{t('acceptQualityHint')}</p>
      ) : null}
      {status === 'FAILED' ? <p className="text-xs text-muted">{t('retryHint')}</p> : null}
      {status === 'FAILED' ? (
        <RerunFromStage
          stages={stages}
          pending={pending}
          onRerun={(stage) => act((id) => rerunFromAction(id, stage))}
        />
      ) : null}
      {confirming ? (
        <div
          role="alertdialog"
          aria-label={t('cancel')}
          className="flex flex-col gap-3 border border-amber px-4 py-3"
        >
          <p className="text-sm text-amber">{t('cancelConfirm')}</p>
          <div className="flex flex-wrap gap-2">
            <Button tone="quiet" disabled={pending} onClick={() => act(cancelAction)}>
              {t('cancelYes')}
            </Button>
            <Button tone="quiet" disabled={pending} onClick={() => setConfirming(false)}>
              {t('cancelNo')}
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-amber">
          [chyba] {error}
        </p>
      ) : null}
    </div>
  );
};
