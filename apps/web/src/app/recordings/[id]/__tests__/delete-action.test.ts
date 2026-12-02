import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createRecording,
  getRecordingProgress,
  migrate,
  openDatabase,
  type StudioDatabase,
} from '@studio/db';
import { requireViewer } from '@/lib/auth/viewer';
import { deleteAction } from '../actions';

let db: StudioDatabase;
let directory: string;
jest.mock('next/cache', () => ({ revalidatePath: jest.fn() }));
jest.mock('@/lib/auth/viewer', () => ({ requireViewer: jest.fn() }));
jest.mock('@/lib/data/database', () => ({ writeDatabase: () => db }));

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'studio-delete-'));
  db = openDatabase(join(directory, 'db.sqlite'));
  migrate(db);
  jest.mocked(requireViewer).mockResolvedValue({ email: 'org@example.test' });
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

const create = () =>
  createRecording(db, {
    createdBy: 'test',
    input: {
      eventName: 'Meetup',
      eventDate: '2026-12-01',
      talkTitle: 'Talk',
      speakerName: 'Speaker',
      language: 'cs',
      vocabulary: [],
      consentConfirmed: true,
      profile: 'single_video',
      mode: 'review',
      outputs: ['transcript'],
    },
  });

it('deletes a draft through an authenticated server action and permits a repeated request', async () => {
  const { id } = create();
  expect(await deleteAction(id)).toBeNull();
  expect(getRecordingProgress(db, id)).toBeNull();
  expect(await deleteAction(id)).toBeNull();
});
it('refuses deletion when organizer authentication fails', async () => {
  const { id } = create();
  jest.mocked(requireViewer).mockRejectedValue(new Error('unauthorized'));
  await expect(deleteAction(id)).rejects.toThrow('unauthorized');
  expect(getRecordingProgress(db, id)).not.toBeNull();
});
it('rejects a malformed recording ID', async () => {
  expect(await deleteAction('../other')).toEqual({ error: 'not_found' });
});
