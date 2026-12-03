'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { REEL_MODES } from '@studio/contracts';
import { changeReelSettingsAction } from '@/app/recordings/[id]/actions';
import { Button } from '@/components/ui/button';

export const ReelRevisionSettings = ({
  recordingId,
  mode,
  count,
  durationSeconds,
}: {
  recordingId: string;
  mode: 'montage' | 'sections';
  count: number;
  durationSeconds?: number | undefined;
}) => {
  const t = useTranslations();
  const router = useRouter();
  const id = useId();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <details className="border border-line p-3 text-xs">
      <summary className="cursor-pointer text-azure">{t('reels.settingsTitle')}</summary>
      <form
        className="mt-4 flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          start(async () => {
            try {
              const result = await changeReelSettingsAction(recordingId, {
                mode: form.get('mode'),
                count: Number(form.get('count')),
                durationSeconds:
                  String(form.get('durationSeconds') ?? '').trim() === ''
                    ? undefined
                    : Number(form.get('durationSeconds')),
              });
              setError(result ? t(`actions.errors.${result.error}`) : null);
              if (!result) {
                router.refresh();
              }
            } catch {
              setError(t('actions.errors.invalid_input'));
            }
          });
        }}
      >
        <fieldset className="flex flex-col gap-3" disabled={pending}>
          <legend className="mb-2">{t('newRecording.reelSettings')}</legend>
          {REEL_MODES.map((item) => (
            <label key={item} className="flex items-start gap-2">
              <input type="radio" name="mode" value={item} defaultChecked={mode === item} />
              <span>
                {t(`newRecording.reelModes.${item}.label`)}
                <br />
                <span className="text-muted">{t(`newRecording.reelModes.${item}.hint`)}</span>
              </span>
            </label>
          ))}
          <label htmlFor={id}>{t('newRecording.reelCount')}</label>
          <input
            id={id}
            type="number"
            name="count"
            min={1}
            max={10}
            step={1}
            defaultValue={count}
            className="w-24 border border-line bg-surface px-2 py-2 text-ink"
            required
          />
          <label htmlFor={`${id}-duration`}>{t('newRecording.reelDuration')}</label>
          <input
            id={`${id}-duration`}
            type="number"
            name="durationSeconds"
            min={5}
            max={180}
            step={1}
            defaultValue={durationSeconds ?? ''}
            aria-describedby={`${id}-duration-hint`}
            className="w-24 border border-line bg-surface px-2 py-2 text-ink"
          />
          <p id={`${id}-duration-hint`} className="text-muted">
            {t('newRecording.reelDurationHint')}
          </p>
        </fieldset>
        <p className="text-muted">{t('reels.regenerateHint')}</p>
        <Button type="submit" disabled={pending}>
          {pending ? t('actions.working') : t('reels.regenerate')}
        </Button>
        {error ? (
          <p role="alert" className="text-amber">
            [chyba] {error}
          </p>
        ) : null}
      </form>
    </details>
  );
};
