import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Reads migrations/*.sql directly (generator and tests). Runtime code uses the embedded copy.
export const MIGRATIONS_DIR = join(__dirname, '..', 'migrations');

const MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export type Migration = { version: number; name: string; sql: string };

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
