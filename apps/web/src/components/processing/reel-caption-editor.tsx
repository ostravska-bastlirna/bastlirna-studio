'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { CaptionCue } from '@studio/contracts';
import { saveReelCaptionsAction } from '@/app/recordings/[id]/actions';
import { Button } from '@/components/ui/button';

export const ReelCaptionEditor = ({
  recordingId,
  highlightId,
  cues,
}: {
  recordingId: string;
  highlightId: string;
  cues: CaptionCue[];
}) => {
  const t = useTranslations();
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [texts, setTexts] = useState(cues.map((cue) => cue.text));
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <Button
        tone="quiet"
        onClick={() => {
          setTexts(cues.map((cue) => cue.text));
          setOpen(true);
        }}
      >
        {t('reels.editCaptions')}
      </Button>
    );
  }

  return (
    <form
      className="flex flex-col gap-3 border-t border-line pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        start(async () => {
          try {
            const result = await saveReelCaptionsAction(recordingId, highlightId, texts);
            setError(result ? t(`actions.errors.${result.error}`) : null);
            if (!result) {
              setOpen(false);
              router.refresh();
            }
          } catch {
            setError(t('actions.errors.invalid_input'));
          }
        });
      }}
    >
      <p className="text-xs text-muted">{t('reels.captionHint')}</p>
      <div className="flex max-h-96 flex-col gap-3 overflow-y-auto">
        {cues.map((cue, index) => (
          <div key={index} className="flex flex-col gap-1">
            <label htmlFor={`${id}-${index}`} className="text-xs text-muted">
              {t('reels.captionText', { number: index + 1 })} · {cue.start.toFixed(1)}–
              {cue.end.toFixed(1)} s
            </label>
            <textarea
              id={`${id}-${index}`}
              value={texts[index] ?? ''}
              maxLength={300}
              rows={2}
              disabled={pending}
              className="w-full border border-line bg-surface px-2 py-2 text-xs text-ink"
              onChange={(event) =>
                setTexts((previous) =>
                  previous.map((text, i) => (i === index ? event.target.value : text)),
                )
              }
            />
          </div>
        ))}
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? t('actions.working') : t('reels.saveCaptions')}
      </Button>
      <Button tone="quiet" disabled={pending} onClick={() => setOpen(false)}>
        {t('reels.cancelEdit')}
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-amber">
          [chyba] {error}
        </p>
      ) : null}
    </form>
  );
};
