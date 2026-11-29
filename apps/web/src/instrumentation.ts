// Runs once per server start. The web app owns the SQLite schema (AGENTS.md).
export const register = async () => {
  if (process.env.NEXT_RUNTIME !== 'nodejs') {
    return;
  }

  const { migrate, openDatabase } = await import('@studio/db');
  const { env } = await import('@/env');
  const db = openDatabase(env.DATABASE_PATH);

  try {
    migrate(db);
  } finally {
    db.close();
  }
};
