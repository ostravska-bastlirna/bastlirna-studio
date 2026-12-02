import type { useTranslations } from 'next-intl';

/**
 * Remaining upload time from the measured speed. Speed is smoothed in the store, so the
 * estimate moves calmly; it is still an estimate and is shown rounded up.
 */

/** Weight of the newest one-second speed sample in the moving average. */
export const SPEED_SMOOTHING = 0.3;

export const smoothSpeed = (previous: number | null, sample: number) =>
  previous === null ? sample : previous + SPEED_SMOOTHING * (sample - previous);

/** Milliseconds left, or null without a usable speed. */
export const remainingMs = (size: number, sent: number, speed: number | null) => {
  if (!speed || speed <= 0 || !Number.isFinite(speed)) {
    return null;
  }

  return (Math.max(0, size - sent) / speed) * 1000;
};

export type RemainingTime =
  | { unit: 'hours'; hours: number; minutes: number }
  | { unit: 'minutes'; minutes: number }
  | { unit: 'seconds'; seconds: number };

/** Rounded up: minutes above a minute, five-second steps below it. */
export const remainingTime = (ms: number): RemainingTime => {
  const seconds = Math.max(0, Math.ceil(ms / 1000));

  if (seconds < 60) {
    return { unit: 'seconds', seconds: Math.max(5, Math.ceil(seconds / 5) * 5) };
  }

  const minutes = Math.ceil(seconds / 60);

  if (minutes < 60) {
    return { unit: 'minutes', minutes };
  }

  return { unit: 'hours', hours: Math.floor(minutes / 60), minutes: minutes % 60 };
};

type Translate = ReturnType<typeof useTranslations<'upload'>>;

/** "zbývá ~12 min" for a running upload, or null without an estimate. */
export const remainingText = (t: Translate, ms: number | null) => {
  if (ms === null) {
    return null;
  }

  const time = remainingTime(ms);

  switch (time.unit) {
    case 'hours':
      return t('remaining.hours', { hours: time.hours, minutes: time.minutes });
    case 'minutes':
      return t('remaining.minutes', { minutes: time.minutes });
    default:
      return t('remaining.seconds', { seconds: time.seconds });
  }
};
