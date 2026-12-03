'use client';

import { useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { saveReelTimelineAction, resetReelTimelineAction } from '@/app/recordings/[id]/actions';
import { Button } from '@/components/ui/button';
import { VideoPlayer } from './video-player';

type Range = { start: number; end: number };
type Props = {
  recordingId: string;
  highlightId: string;
  title: string;
  previewId: string;
  version: string;
  segments: Range[];
  edited: boolean;
};

const clock = (seconds: number) => {
  const tenths = Math.round(seconds * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
};
const merged = (ranges: Range[]) =>
  ranges
    .toSorted((a, b) => a.start - b.start)
    .reduce<Range[]>((result, part) => {
      const previous = result.at(-1);
      if (previous && part.start <= previous.end) {
        previous.end = Math.max(previous.end, part.end);
      } else {
        result.push({ ...part });
      }

      return result;
    }, []);

export const ReelTimeline = ({
  recordingId,
  highlightId,
  title,
  previewId,
  version,
  segments,
  edited,
}: Props) => {
  const t = useTranslations('reelTimeline');
  const videoText = useTranslations('reels');
  const actionText = useTranslations('actions');
  const router = useRouter();
  const id = useId();
  const video = useRef<HTMLVideoElement>(null);
  const [position, setPosition] = useState(0);
  const [from, setFrom] = useState(0);
  const [until, setUntil] = useState(0);
  const [excluded, setExcluded] = useState<Range[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [submitted, setSubmitted] = useState(false);
  const total = segments.reduce((sum, part) => sum + part.end - part.start, 0);
  const cuts = merged(excluded);
  const remaining = total - cuts.reduce((sum, part) => sum + part.end - part.start, 0);
  const busy = pending || submitted;
  let offset = 0;
  const passages = segments.map((part) => {
    const item = { ...part, offset };
    offset += part.end - part.start;
    return item;
  });
  const seek = (value: number) => {
    const time = Math.min(total, Math.max(0, value));
    setPosition(time);
    if (video.current) {
      video.current.currentTime = time;
    }
  };
  const submit = (reset: boolean) => {
    video.current?.pause();
    setError(null);
    start(async () => {
      try {
        const result = reset
          ? await resetReelTimelineAction(recordingId, highlightId, previewId, version)
          : await saveReelTimelineAction(recordingId, highlightId, previewId, version, excluded);
        if (result) {
          setError(actionText(`errors.${result.error}`));
        } else {
          setSubmitted(true);
          router.refresh();
        }
      } catch {
        setError(actionText('errors.invalid_input'));
      }
    });
  };

  return (
    <section
      data-reel-timeline
      className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]"
      aria-labelledby={`${id}-title`}
    >
      <VideoPlayer
        portrait
        videoRef={video}
        src={`/api/recordings/${recordingId}/artifacts/${previewId}?revision=${encodeURIComponent(version)}`}
        label={videoText('previewLabel', { title })}
        onTimeUpdate={(event) => setPosition(Math.min(total, event.currentTarget.currentTime))}
      />
      <div className="flex min-w-0 flex-col gap-4">
        <h3 id={`${id}-title`} className="text-sm text-ink">
          {t('title')}
        </h3>
        <p className="max-w-[70ch] text-xs text-muted">{t('hint')}</p>
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
          <legend className="sr-only">{t('title')}</legend>
          <div className="flex justify-between gap-2 text-xs tabular-nums text-muted">
            <span>
              {clock(position)} / {clock(total)}
            </span>
            <span>{t('remaining', { seconds: remaining.toFixed(1) })}</span>
          </div>
          <div className="relative h-12 border border-line bg-ground" aria-label={t('markedTrack')}>
            <div className="absolute inset-0 flex overflow-hidden">
              {passages.map((part, index) => (
                <button
                  key={index}
                  type="button"
                  className="min-w-0 overflow-hidden border-r border-line px-1 text-xs text-azure focus-visible:outline-2 focus-visible:outline-azure"
                  style={{ width: `${((part.end - part.start) / total) * 100}%` }}
                  title={t('passageSource', {
                    number: index + 1,
                    from: clock(part.start),
                    until: clock(part.end),
                  })}
                  aria-label={t('passageSource', {
                    number: index + 1,
                    from: clock(part.start),
                    until: clock(part.end),
                  })}
                  onClick={() => {
                    setFrom(part.offset);
                    setUntil(part.offset + part.end - part.start);
                    seek(part.offset);
                  }}
                >
                  {index + 1}
                </button>
              ))}
            </div>
            {cuts.map((part, index) => (
              <div
                key={index}
                className="pointer-events-none absolute inset-y-0 overflow-hidden border-x-2 border-amber bg-amber/20 text-center text-xs text-ink"
                style={{
                  left: `${(part.start / total) * 100}%`,
                  width: `${((part.end - part.start) / total) * 100}%`,
                }}
              >
                [−]
              </div>
            ))}
            {until > from ? (
              <div
                className="pointer-events-none absolute bottom-0 h-1 bg-azure"
                style={{
                  left: `${(from / total) * 100}%`,
                  width: `${((until - from) / total) * 100}%`,
                }}
              />
            ) : null}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-0.5 bg-ink"
              style={{ left: `${(position / total) * 100}%` }}
            />
          </div>
          <label className="flex flex-col gap-2 text-xs text-muted">
            {t('seek')}
            <input
              type="range"
              min={0}
              max={total}
              step={0.1}
              value={position}
              aria-valuetext={clock(position)}
              className="w-full accent-azure"
              onChange={(event) => seek(Number(event.target.value))}
            />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            {(['from', 'until'] as const).map((edge) => (
              <div key={edge} className="flex flex-col gap-2">
                <label htmlFor={`${id}-${edge}`} className="text-xs text-muted">
                  {t(edge)}
                </label>
                <input
                  id={`${id}-${edge}`}
                  type="number"
                  min={0}
                  max={total}
                  step="any"
                  value={edge === 'from' ? from : until}
                  className="w-full border border-line bg-surface px-2 py-2 text-sm text-ink"
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (edge === 'from') {
                      setFrom(value);
                    } else {
                      setUntil(value);
                    }
                  }}
                />
                <input
                  type="range"
                  min={0}
                  max={total}
                  step={0.1}
                  value={Math.min(total, Math.max(0, edge === 'from' ? from : until))}
                  aria-label={t(edge)}
                  className="w-full accent-azure"
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (edge === 'from') {
                      setFrom(value);
                    } else {
                      setUntil(value);
                    }

                    seek(value);
                  }}
                />
                <Button
                  tone="quiet"
                  onClick={() => (edge === 'from' ? setFrom(position) : setUntil(position))}
                >
                  {t(edge === 'from' ? 'startHere' : 'endHere')}
                </Button>
              </div>
            ))}
          </div>
          <Button
            tone="quiet"
            disabled={
              excluded.length >= 50 ||
              !Number.isFinite(from) ||
              !Number.isFinite(until) ||
              from < 0 ||
              until > total ||
              until - from < 1 / 30
            }
            onClick={() => {
              setExcluded((old) => [...old, { start: from, end: until }]);
              setError(null);
            }}
          >
            {t('mark')}
          </Button>
          {excluded.length ? (
            <ul className="flex flex-col gap-2" aria-label={t('marked')}>
              {excluded.map((part, index) => (
                <li
                  key={index}
                  className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-amber pl-2 text-xs"
                >
                  <button
                    type="button"
                    className="text-amber underline"
                    onClick={() => seek(part.start)}
                  >
                    {t('cut')} {clock(part.start)}–{clock(part.end)}
                  </button>
                  <Button
                    tone="quiet"
                    onClick={() => setExcluded((old) => old.filter((_, i) => i !== index))}
                    aria-label={t('undoRange', { from: clock(part.start), until: clock(part.end) })}
                  >
                    {t('undo')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted">{t('empty')}</p>
          )}
          {remaining < 0.5 ? (
            <p role="alert" className="text-xs text-amber">
              {t('tooShort')}
            </p>
          ) : null}
          <p className="max-w-[70ch] text-xs text-muted">{t('renderHint')}</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={!excluded.length || remaining < 0.5} onClick={() => submit(false)}>
              {t('render')}
            </Button>
            {edited ? (
              <Button tone="quiet" onClick={() => submit(true)}>
                {t('reset')}
              </Button>
            ) : null}
          </div>
        </fieldset>
        {busy ? (
          <p role="status" className="text-xs text-azure">
            {t('working')}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-amber">
            [chyba] {error}
          </p>
        ) : null}
      </div>
    </section>
  );
};
