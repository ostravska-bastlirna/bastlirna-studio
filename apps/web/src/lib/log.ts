import 'server-only';

import * as Sentry from '@sentry/nextjs';

import { sentryLogger } from '@/lib/observability/sentry-logger';

/**
 * JSON-lines logs in the worker's format (`time`, `level`, `logger`, `message`, fields),
 * so `docker logs` of web and worker read the same. Fields carry IDs, sizes, offsets,
 * statuses and durations only: never file names, transcripts, user input or credentials.
 * `LOG_LEVEL=debug` adds per-request detail.
 *
 * With `SENTRY_DSN` set, every written line also becomes a Sentry log, and errors become
 * Sentry issues through `sentryLogger`, fingerprinted by logger and message.
 */

type Level = 'debug' | 'info' | 'warn' | 'error';
type Value = string | number | boolean | null | undefined;
export type LogFields = Record<string, Value>;

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const threshold = (): number => {
  const configured = process.env.LOG_LEVEL?.toLowerCase();

  return configured && configured in ORDER ? ORDER[configured as Level] : ORDER.info;
};

const toSentry = (level: Level, logger: string, message: string, fields: LogFields) => {
  if (!process.env.SENTRY_DSN?.trim()) {
    return;
  }

  const attributes: Record<string, string | number | boolean> = { logger };

  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null) {
      attributes[key] = value;
    }
  }

  Sentry.logger[level](message, attributes);

  if (level === 'error') {
    sentryLogger({
      type: 'error',
      message,
      context: attributes,
      tags: { source: 'log', logger },
      fingerprint: [logger, message],
    });
  }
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

  toSentry(level, logger, message, fields);
};

export const createLogger = (logger: string) => ({
  debug: (message: string, fields?: LogFields) => write('debug', logger, message, fields),
  info: (message: string, fields?: LogFields) => write('info', logger, message, fields),
  warn: (message: string, fields?: LogFields) => write('warn', logger, message, fields),
  error: (message: string, fields?: LogFields) => write('error', logger, message, fields),
});

/** Name of an unexpected error without its message (messages may echo input). */
export const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);
