import { getWorkerHealth } from '../workers';
import { createTestDatabase } from './helpers';

const NOW = new Date('2026-11-30T22:30:00.000Z');

const report = (
  db: ReturnType<typeof createTestDatabase>['db'],
  workerId: string,
  admission: 'open' | 'paused',
  reasons: string[],
  staleAfter: string,
) =>
  db
    .prepare(
      `INSERT INTO worker_status (worker_id, admission, reasons_json, seen_at, stale_after, changed_at)
       VALUES (?, ?, ?, '2026-11-30T22:29:00.000Z', ?, '2026-11-30T22:00:00.000Z')`,
    )
    .run(workerId, admission, JSON.stringify(reasons), staleAfter);

describe('worker health', () => {
  it('is unknown before any worker reports', () => {
    const { db, dispose } = createTestDatabase();

    expect(getWorkerHealth(db, NOW)).toEqual({ state: 'unknown', reasons: [], seenAt: null });
    dispose();
  });

  it('reports paused admission with its reasons', () => {
    const { db, dispose } = createTestDatabase();

    report(db, 'w1', 'paused', ['low_disk', 'not_a_reason'], '2026-11-30T22:33:00.000Z');
    expect(getWorkerHealth(db, NOW)).toEqual({
      state: 'paused',
      reasons: ['low_disk'],
      seenAt: '2026-11-30T22:29:00.000Z',
    });
    dispose();
  });

  it('explains a wait for the host scheduler', () => {
    const { db, dispose } = createTestDatabase();

    report(db, 'w1', 'paused', ['scheduler_busy'], '2026-11-30T22:33:00.000Z');
    expect(getWorkerHealth(db, NOW)).toMatchObject({
      state: 'paused',
      reasons: ['scheduler_busy'],
    });
    dispose();
  });

  it('is silent when every report is past its stale time', () => {
    const { db, dispose } = createTestDatabase();

    report(db, 'w1', 'open', [], '2026-11-30T22:20:00.000Z');
    expect(getWorkerHealth(db, NOW).state).toBe('silent');
    dispose();
  });

  it('is ready when any live worker admits work', () => {
    const { db, dispose } = createTestDatabase();

    report(db, 'w1', 'paused', ['high_load'], '2026-11-30T22:33:00.000Z');
    report(db, 'w2', 'open', [], '2026-11-30T22:33:00.000Z');
    expect(getWorkerHealth(db, NOW).state).toBe('ready');
    dispose();
  });

  it('rejects a reasons value that is not an array', () => {
    const { db, dispose } = createTestDatabase();

    expect(() =>
      db
        .prepare(
          `INSERT INTO worker_status (worker_id, admission, reasons_json, seen_at, stale_after, changed_at)
           VALUES ('w', 'open', '{}', 'a', 'b', 'c')`,
        )
        .run(),
    ).toThrow(/CHECK/);
    dispose();
  });
});
