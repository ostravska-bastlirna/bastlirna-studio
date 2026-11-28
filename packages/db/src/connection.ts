import Database from 'better-sqlite3';

export type StudioDatabase = Database.Database;

type OpenDatabaseOptions = {
  readonly?: boolean;
  busyTimeoutMs?: number;
};

// SQLite must live on a local filesystem (PLAN.md R4). WAL lets the web app read while
// the worker writes; busy_timeout makes short write contention wait instead of failing.
export const openDatabase = (path: string, options: OpenDatabaseOptions = {}): StudioDatabase => {
  const db = new Database(path, { readonly: options.readonly ?? false, fileMustExist: false });

  db.pragma(`busy_timeout = ${Math.trunc(options.busyTimeoutMs ?? 5000)}`);
  db.pragma('foreign_keys = ON');
  if (!options.readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
  }

  return db;
};
