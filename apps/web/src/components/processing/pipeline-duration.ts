type TimedStage = {
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
};

/**
 * Processing time of a finished pipeline: the sum of its succeeded stages, in whole
 * seconds. Waiting in the queue or for the organizer's review is not counted. Null when
 * no stage has both times.
 */
export const pipelineSeconds = (stages: readonly TimedStage[]): number | null => {
  let total = 0;
  let counted = false;

  for (const stage of stages) {
    if (stage.status !== 'succeeded' || !stage.startedAt || !stage.finishedAt) {
      continue;
    }

    const ms = Date.parse(stage.finishedAt) - Date.parse(stage.startedAt);

    if (Number.isFinite(ms) && ms >= 0) {
      total += ms;
      counted = true;
    }
  }

  return counted ? Math.round(total / 1000) : null;
};

/** `1 h 4 min 9 s`, `4 min 9 s` or `9 s`. */
export const formatDuration = (seconds: number): string => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;

  if (hours > 0) {
    return `${hours} h ${minutes} min ${rest} s`;
  }

  return minutes > 0 ? `${minutes} min ${rest} s` : `${rest} s`;
};
