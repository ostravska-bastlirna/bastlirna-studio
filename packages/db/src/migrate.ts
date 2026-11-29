import type { StudioDatabase } from './connection';
import type { Migration } from './migration-files';
import { MIGRATIONS } from './migrations.generated';

export type { Migration } from './migration-files';

export const schemaVersion = (db: StudioDatabase): number =>
  db.pragma('user_version', { simple: true }) as number;

// Forward-only. Each migration and its version bump commit together; BEGIN IMMEDIATE
// serializes concurrent starters so a migration never runs twice.
export const migrate = (
  db: StudioDatabase,
  migrations: readonly Migration[] = MIGRATIONS,
): number => {
  const apply = db.transaction(() => {
    const current = schemaVersion(db);

    if (current > migrations.length) {
      throw new Error(`Database schema ${current} is newer than this build (${migrations.length})`);
    }

    for (const migration of migrations.slice(current)) {
      db.exec(migration.sql);
      db.pragma(`user_version = ${migration.version}`);
    }

    return schemaVersion(db);
  });

  return apply.immediate();
};
