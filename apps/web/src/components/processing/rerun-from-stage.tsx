'use client';

import { useId, useState } from 'react';

import { useTranslations } from 'next-intl';

import type { StageName, StageStatus } from '@studio/contracts';

import { Button } from '@/components/ui/button';

export type RerunStage = { name: StageName; status: StageStatus };

type RerunFromStageProps = {
  stages: RerunStage[];
  pending: boolean;
  onRerun: (stage: StageName) => void;
  initiallyOpen?: boolean;
};

const FINISHED: StageStatus[] = ['succeeded', 'failed'];

/** Picks a finished stage to run again from; the failed stage is the default choice. */
export const RerunFromStage = ({
  stages,
  pending,
  onRerun,
  initiallyOpen = false,
}: RerunFromStageProps) => {
  const t = useTranslations();
  const selectId = useId();
  const choices = stages.filter((stage) => FINISHED.includes(stage.status));
  const fallback = choices.find((stage) => stage.status === 'failed') ?? choices.at(-1);
  const [open, setOpen] = useState(initiallyOpen);
  const [selected, setSelected] = useState<StageName | undefined>(fallback?.name);

  if (!fallback) {
    return null;
  }

  if (!open) {
    return (
      <Button tone="quiet" disabled={pending} onClick={() => setOpen(true)}>
        {t('actions.rerunFrom')}
      </Button>
    );
  }

  return (
    <div className="flex w-full flex-col gap-3 border border-line px-4 py-3">
      <label htmlFor={selectId} className="text-xs text-muted">
        {t('actions.rerunFromLabel')}
      </label>
      <select
        id={selectId}
        value={selected}
        disabled={pending}
        onChange={(event) => setSelected(event.target.value as StageName)}
        className="w-fit rounded-none border border-line bg-ground px-3 py-1.5 text-sm text-ink focus-visible:outline-2 focus-visible:outline-azure"
      >
        {choices.map((stage) => (
          <option key={stage.name} value={stage.name}>
            {t(`stageTag.${stage.status}`)} {t(`stage.${stage.name}`)}
          </option>
        ))}
      </select>
      <p className="text-xs text-muted">{t('actions.rerunFromHint')}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          tone="quiet"
          disabled={pending || !selected}
          onClick={() => (selected ? onRerun(selected) : undefined)}
        >
          {pending ? t('actions.working') : t('actions.rerunFromConfirm')}
        </Button>
        <Button tone="quiet" disabled={pending} onClick={() => setOpen(false)}>
          {t('actions.rerunFromClose')}
        </Button>
      </div>
    </div>
  );
};
