import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { migrate, openDatabase, type StudioDatabase } from '@studio/db';
import { createRecordingAction } from '../actions';

let db: StudioDatabase;
let directory: string;
jest.mock('next/navigation', () => ({
  redirect: () => {
    throw new Error('redirect');
  },
}));
jest.mock('@/lib/auth/viewer', () => ({
  requireViewer: async () => ({ email: 'org@example.test' }),
}));
jest.mock('@/lib/data/database', () => ({ writeDatabase: () => db }));

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'studio-create-'));
  db = openDatabase(join(directory, 'db.sqlite'));
  migrate(db);
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

const form = (duration: string | undefined) => {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    eventName: 'Meetup',
    eventDate: '2026-12-01',
    talkTitle: 'Talk',
    speakerName: 'Speaker',
    language: 'cs',
    profile: 'single_video',
    mode: 'review',
    outputs: 'reels',
    consentConfirmed: 'on',
  })) {
    data.set(key, value);
  }
  if (duration !== undefined) {
    data.set('reelDurationSeconds', duration);
  }

  return data;
};

it.each([undefined, '', '  ', '90'])('persists optional reel duration %s', async (duration) => {
  await expect(createRecordingAction(null, form(duration))).rejects.toThrow('redirect');
  const row = db.prepare('SELECT input_json FROM recordings').get() as { input_json: string };
  expect(JSON.parse(row.input_json).reelSettings).toEqual({
    mode: 'montage',
    count: 1,
    ...(duration === '90' ? { durationSeconds: 90 } : {}),
  });
});

it.each(['0', '181', '20.5', 'abc'])(
  'rejects invalid duration %s without creating a recording',
  async (duration) => {
    const state = await createRecordingAction(null, form(duration));
    expect(state?.errors.reelDurationSeconds).toBe('invalid');
    expect(state?.values.reelDurationSeconds).toBe(duration);
    expect(db.prepare('SELECT id FROM recordings').all()).toEqual([]);
  },
);
