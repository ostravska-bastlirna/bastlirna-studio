import * as Sentry from '@sentry/nextjs';

// Runs once per server start. The web app owns the SQLite schema (AGENTS.md).
export const register = async () => {
  if (process.env.NEXT_RUNTIME === 'edge') {
    await import('@/lib/observability/sentry-server');

    return;
  }

  if (process.env.NEXT_RUNTIME !== 'nodejs') {
    return;
  }

  await import('@/lib/observability/sentry-server');

  const { migrate, openDatabase } = await import('@studio/db');
  const { env } = await import('@/env');
  const db = openDatabase(env.DATABASE_PATH);

  try {
    migrate(db);
  } finally {
    db.close();
  }
};

export const onRequestError = Sentry.captureRequestError;
