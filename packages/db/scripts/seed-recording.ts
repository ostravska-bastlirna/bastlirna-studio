// Test helper for the cross-language queue test: migrates the database at argv[2] with the
// real runner, creates and submits one recording, and prints its ID.
import { openDatabase } from '../src/connection';
import { migrate } from '../src/migrate';
import { createRecording, startUpload, submitForProcessing } from '../src/recordings';

const path = process.argv[2];

if (!path) {
  throw new Error('usage: seed-recording.ts <database path>');
}

const db = openDatabase(path);

migrate(db);
const recording = createRecording(db, {
  createdBy: 'integration-test',
  input: {
    eventName: 'Bastlírna test',
    eventDate: '2026-12-16',
    talkTitle: 'Test talk',
    speakerName: 'Test Speaker',
    language: 'cs',
    vocabulary: [],
    consentConfirmed: true,
    profile: 'single_video',
    mode: 'review',
    outputs: ['transcript'],
  },
});

startUpload(db, recording.id);
submitForProcessing(db, recording.id, { pipelineVersion: 'test', maxAttempts: 1 });
db.close();
process.stdout.write(`${recording.id}\n`);
