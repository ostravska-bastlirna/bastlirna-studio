'use client';

import { useState, useTransition } from 'react';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';

import type { HighlightView } from '@studio/db';

import { selectHighlightAction } from '@/app/recordings/[id]/actions';
import { Button } from '@/components/ui/button';

type ReelPickerProps = { recordingId: string; highlights: HighlightView[]; editable: boolean };

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60);
  const rest = String(whole % 60).padStart(2, '0');

  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${rest}`
    : `${minutes}:${rest}`;
};

/**
 * Reel candidates with their half-size previews. During review organizers choose which
 * ones the reels stage renders; afterwards the list only shows what was chosen.
 */
export const ReelPicker = ({ recordingId, highlights, editable }: ReelPickerProps) => {
  const t = useTranslations();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (highlights.length === 0) {
    return null;
  }

  const selectedCount = highlights.filter((item) => item.selected).length;

  const toggle = (item: HighlightView) => {
    setBusyId(item.id);
    start(async () => {
      const result = await selectHighlightAction(recordingId, item.id, !item.selected);

      setError(result ? t(`actions.errors.${result.error}`) : null);
      setBusyId(null);
      router.refresh();
    });
  };

  return (
    <section className="flex flex-col gap-4" aria-labelledby="reels-title">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="reels-title" className="text-sm text-muted lowercase">
          {t('reels.title')}
        </h2>
        <p className={`text-xs ${selectedCount === 0 ? 'text-amber' : 'text-muted'}`}>
          {t('reels.count', { selected: selectedCount, total: highlights.length })}
        </p>
      </div>
      <p className="max-w-[70ch] text-xs text-muted">
        {editable ? t('reels.hint') : t('reels.locked')}
      </p>
      <ul className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
        {highlights.map((item) => (
          <li
            key={item.id}
            className={`flex flex-col gap-3 border p-3 ${item.selected ? 'border-azure' : 'border-line'}`}
          >
            {item.previewArtifactId ? (
              <video
                controls
                preload="metadata"
                src={`/api/recordings/${recordingId}/artifacts/${item.previewArtifactId}`}
                aria-label={t('reels.previewLabel', { title: item.title })}
                className="aspect-[9/16] w-full max-w-[16rem] self-center bg-surface"
              />
            ) : (
              <p className="text-xs text-muted">{t('reels.noPreview')}</p>
            )}
            <p className="flex items-baseline justify-between gap-3 text-xs">
              <span className={item.selected ? 'text-azure' : 'text-muted'}>
                [{item.selected ? t('reels.selected') : t('reels.skipped')}]
              </span>
              <span className="text-muted tabular-nums">
                {item.id} · {clock(item.start)}–{clock(item.end)}
              </span>
            </p>
            <p className="text-sm text-ink">{item.title}</p>
            <p className="text-xs text-muted">{item.hook}</p>
            {item.updatedBy ? (
              <p className="text-xs text-muted">{t('reels.changedBy', { who: item.updatedBy })}</p>
            ) : null}
            {editable ? (
              <Button
                tone="quiet"
                aria-pressed={item.selected}
                disabled={pending}
                onClick={() => toggle(item)}
              >
                {busyId === item.id
                  ? t('actions.working')
                  : item.selected
                    ? t('reels.unselect')
                    : t('reels.select')}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="text-xs text-amber">
          [chyba] {error}
        </p>
      ) : null}
    </section>
  );
};
