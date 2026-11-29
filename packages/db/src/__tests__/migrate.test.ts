import { RECORDING_STATUSES, STAGE_STATUSES } from '@studio/contracts';

import { openDatabase } from '../connection';
import { migrate, schemaVersion } from '../migrate';
import { loadMigrations } from '../migration-files';
import { MIGRATIONS } from '../migrations.generated';
import { createTestDatabase } from './helpers';

describe('migrations', () => {
  it('applies all migrations once and is idempotent', () => {
    const { db, path, dispose } = createTestDatabase();
    const expected = loadMigrations().length;

    expect(schemaVersion(db)).toBe(expected);
    expect(migrate(db)).toBe(expected);

    const second = openDatabase(path);

    expect(migrate(second)).toBe(expected);
    second.close();
    dispose();
  });

  it('uses WAL and enforces foreign keys', () => {
    const { db, dispose } = createTestDatabase();

    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    dispose();
  });

  it('refuses a database newer than the build', () => {
    const { db, dispose } = createTestDatabase();

    db.pragma('user_version = 99');
    expect(() => migrate(db)).toThrow(/newer than this build/);
    dispose();
  });

  it('accepts exactly the contract statuses in CHECK constraints', () => {
    const { db, dispose } = createTestDatabase();
    const insertRecording = db.prepare(
      `INSERT INTO recordings (id, status, profile, mode, input_json, created_by, created_at, updated_at)
       VALUES (?, ?, 'camera_mic', 'review', '{}', 'test', 'now', 'now')`,
    );
    const insertStage = db.prepare(
      `INSERT INTO stages (id, recording_id, name, ordinal, status, max_attempts, pipeline_version,
         lease_owner, lease_expires_at)
       VALUES (?, ?, ?, ?, ?, 1, 'test', 'w', 'later')`,
    );
    const id = (n: number): string => n.toString().padStart(26, '0');

    RECORDING_STATUSES.forEach((status, index) => insertRecording.run(id(index), status));
    expect(() => insertRecording.run(id(90), 'DONE')).toThrow(/CHECK/);
    STAGE_STATUSES.forEach((status, index) =>
      insertStage.run(id(100 + index), id(0), `s${index}`, index, status),
    );
    expect(() => insertStage.run(id(199), id(0), 'x', 99, 'skipped')).toThrow(/CHECK/);
    dispose();
  });

  it('requires a lease for running stages', () => {
    const { db, dispose } = createTestDatabase();
    const id = (n: number): string => n.toString().padStart(26, '0');

    db.prepare(
      `INSERT INTO recordings (id, status, profile, mode, input_json, created_by, created_at, updated_at)
       VALUES (?, 'PROCESSING', 'camera_mic', 'review', '{}', 'test', 'now', 'now')`,
    ).run(id(1));
    expect(() =>
      db
        .prepare(
          `INSERT INTO stages (id, recording_id, name, ordinal, status, max_attempts, pipeline_version)
           VALUES (?, ?, 'probe', 0, 'running', 1, 'test')`,
        )
        .run(id(2), id(1)),
    ).toThrow(/CHECK/);
    dispose();
  });
});

describe('embedded migrations', () => {
  it('match the SQL files (run `pnpm --filter @studio/db generate` after editing them)', () => {
    expect(MIGRATIONS.map((m) => ({ ...m }))).toEqual(loadMigrations());
  });
});
