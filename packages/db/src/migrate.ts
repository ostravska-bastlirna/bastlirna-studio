import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { StudioDatabase } from './connection';

export const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

type Migration = { version: number; name: string; sql: string };

export const loadMigrations = (dir: string = MIGRATIONS_DIR): Migration[] => {
  const migrations = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .map((name) => {
      const match = MIGRATION_FILE.exec(name);

      if (!match?.[1]) {
        throw new Error(`Invalid migration file name: ${name}`);
      }

      return { version: Number(match[1]), name, sql: readFileSync(join(dir, name), 'utf8') };
    })
    .sort((a, b) => a.version - b.version);

  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new Error(`Migrations must be numbered 0001, 0002, … without gaps (${migration.name})`);
    }
  });

  return migrations;
};

export const schemaVersion = (db: StudioDatabase): number =>
  db.pragma('user_version', { simple: true }) as number;

// Forward-only. Each migration and its version bump commit together; BEGIN IMMEDIATE
// serializes concurrent starters so a migration never runs twice.
export const migrate = (db: StudioDatabase, dir: string = MIGRATIONS_DIR): number => {
  const migrations = loadMigrations(dir);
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
