// Web-side steps of the full-flow test (workers/media/tests/e2e): the same packages/db
// functions the web app's pages, server actions and tusd hooks call. Prints JSON.
//
//   e2e-driver.ts create   <db>
//   e2e-driver.ts register <db> <recordingId> <role> <part> <file>   -> { objectKey }
//   e2e-driver.ts finish   <db> <objectKey> <stored file>           (post-finish hook check)
//   e2e-driver.ts submit   <db> <recordingId>
//   e2e-driver.ts approve  <db> <recordingId>
//   e2e-driver.ts status   <db> <recordingId>
//   e2e-driver.ts outputs  <db> <recordingId>
import { openSync, readSync, closeSync, statSync } from 'node:fs';
import { basename } from 'node:path';

import { detectMediaFamily, ROLE_EXTENSIONS, type UploadRole } from '@studio/contracts';

import { listOutputs } from '../src/artifacts';
import { openDatabase } from '../src/connection';
import { migrate } from '../src/migrate';
import { approveReview, createRecording, getRecording, startUpload } from '../src/recordings';
import { finishUpload, registerUpload, submitUploads } from '../src/uploads';

const ACTOR = 'e2e@example.test';
const [command, path, ...args] = process.argv.slice(2);

if (!command || !path) {
  throw new Error('usage: e2e-driver.ts <command> <database path> [...arguments]');
}

const db = openDatabase(path);
const print = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

const head = (file: string) => {
  const buffer = Buffer.alloc(64);
  const handle = openSync(file, 'r');

  try {
    return buffer.subarray(0, readSync(handle, buffer, 0, buffer.length, 0));
  } finally {
    closeSync(handle);
  }
};

try {
  switch (command) {
    case 'create': {
      migrate(db);
      const recording = createRecording(db, {
        createdBy: ACTOR,
        input: {
          eventName: 'Bastlírna E2E',
          eventDate: '2026-12-16',
          talkTitle: 'Meteostanice z ESP32',
          speakerName: 'Jana Nováková',
          language: 'cs',
          vocabulary: ['ESP32'],
          consentConfirmed: true,
          profile: 'camera_mic_screen',
          mode: 'review',
          outputs: ['lecture_video', 'reels', 'transcript', 'subtitles', 'youtube_metadata'],
        },
      });

      startUpload(db, recording.id);
      print({ recordingId: recording.id });
      break;
    }
    case 'register': {
      const [recordingId, role, part, file] = args;
      const registered = registerUpload(db, {
        metadata: {
          recordingId: recordingId ?? '',
          role: role as UploadRole,
          part: Number(part),
          filename: basename(file ?? ''),
          filetype: 'application/octet-stream',
        },
        sizeBytes: statSync(file ?? '').size,
        maxBytes: 50 * 1024 ** 3,
        createdBy: ACTOR,
      });

      print(registered);
      break;
    }
    case 'finish': {
      // Mirrors verifyUpload in apps/web/src/lib/uploads/hooks.ts: size and container check.
      const [objectKey, stored] = args;
      const upload = db
        .prepare('SELECT role, extension FROM uploads WHERE object_key = ?')
        .get(objectKey) as { role: UploadRole; extension: string };
      const family = detectMediaFamily(head(stored ?? ''));
      const expected = ROLE_EXTENSIONS[upload.role][upload.extension];

      print(
        finishUpload(db, {
          objectKey: objectKey ?? '',
          sizeBytes: statSync(stored ?? '').size,
          rejection: family && family === expected ? null : 'unrecognized_format',
        }),
      );
      break;
    }
    case 'submit':
      print(submitUploads(db, args[0] ?? '', { pipelineVersion: 'e2e', maxAttempts: 2 }));
      break;
    case 'approve':
      print(approveReview(db, args[0] ?? '', ACTOR));
      break;
    case 'status':
      print(getRecording(db, args[0] ?? ''));
      break;
    case 'outputs':
      print(listOutputs(db, args[0] ?? ''));
      break;
    default:
      throw new Error(`unknown command ${command}`);
  }
} finally {
  db.close();
}
