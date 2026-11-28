import { secondsSchema } from './primitives';

// Structural fields only. `end > start` is checked by `hasPositiveDuration`, because
// JSON Schema cannot express it; the Python worker repeats the check in its validators.
export const timeRangeShape = {
  start: secondsSchema,
  end: secondsSchema,
};

export const hasPositiveDuration = (range: { start: number; end: number }): boolean =>
  range.end > range.start;

export const POSITIVE_DURATION_MESSAGE = 'end must be greater than start';
