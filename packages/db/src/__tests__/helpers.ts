import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openDatabase, type StudioDatabase } from '../connection';
import { migrate } from '../migrate';

export const validInput = {
  eventName: 'Bastlírna #2',
  eventDate: '2026-12-16',
  talkTitle: 'Jak jsem postavil meteostanici',
  speakerName: 'Jana Nováková',
  language: 'cs',
  vocabulary: ['ESP32'],
  consentConfirmed: true,
  profile: 'camera_mic',
  mode: 'review',
  outputs: ['lecture_video', 'transcript'],
};

type TestDatabase = { db: StudioDatabase; path: string; dispose: () => void };

export const createTestDatabase = (): TestDatabase => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-db-'));
  const path = join(dir, 'studio.sqlite');
  const db = openDatabase(path);

  migrate(db);

  return {
    db,
    path,
    dispose: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
