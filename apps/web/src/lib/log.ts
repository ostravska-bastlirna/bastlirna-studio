import 'server-only';

/**
 * JSON-lines logs in the worker's format (`time`, `level`, `logger`, `message`, fields),
 * so `docker logs` of web and worker read the same. Fields carry IDs, sizes, offsets,
 * statuses and durations only: never file names, transcripts, user input or credentials.
 * `LOG_LEVEL=debug` adds per-request detail.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';
type Value = string | number | boolean | null | undefined;
export type LogFields = Record<string, Value>;

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const threshold = (): number => {
  const configured = process.env.LOG_LEVEL?.toLowerCase();

  return configured && configured in ORDER ? ORDER[configured as Level] : ORDER.info;
};

const write = (level: Level, logger: string, message: string, fields: LogFields = {}) => {
  if (ORDER[level] < threshold()) {
    return;
  }

  const line: Record<string, Value> = {
    time: new Date().toISOString(),
    level,
    logger,
    message,
  };

  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) {
      line[key] = value;
    }
  }

  const text = `${JSON.stringify(line)}\n`;

  if (level === 'error' || level === 'warn') {
    process.stderr.write(text);
  } else {
    process.stdout.write(text);
  }
};

export const createLogger = (logger: string) => ({
  debug: (message: string, fields?: LogFields) => write('debug', logger, message, fields),
  info: (message: string, fields?: LogFields) => write('info', logger, message, fields),
  warn: (message: string, fields?: LogFields) => write('warn', logger, message, fields),
  error: (message: string, fields?: LogFields) => write('error', logger, message, fields),
});

/** Name of an unexpected error without its message (messages may echo input). */
export const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);
