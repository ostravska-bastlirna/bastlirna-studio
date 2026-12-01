// Local design preview only: seeds recordings in several states and simulates a worker
// advancing one of them, so live progress can be seen without media processing.
// Refuses to run in production or on a database whose file name lacks "demo".
import { setTimeout as sleep } from 'node:timers/promises';

import { STAGE_NAMES } from '@studio/contracts';
import {
  createRecording,
  isoNow,
  migrate,
  openDatabase,
  startUpload,
  submitForProcessing,
  type StudioDatabase,
} from '@studio/db';

const path = process.env.DATABASE_PATH ?? '';

if (process.env.NODE_ENV === 'production' || !/demo[^/]*\.sqlite$/.test(path)) {
  throw new Error('demo.ts runs only on a *demo*.sqlite database outside production');
}

const base = (title: string, speaker: string, profile: string) => ({
  eventName: 'Bastlírna #2',
  eventDate: '2026-12-16',
  talkTitle: title,
  speakerName: speaker,
  language: 'cs',
  vocabulary: ['ESP32', 'MQTT'],
  consentConfirmed: true,
  profile,
  mode: 'review',
  outputs: ['lecture_video', 'reels', 'transcript', 'subtitles'],
});

const event = (
  db: StudioDatabase,
  id: string,
  stage: string | null,
  level: string,
  message: string,
) =>
  db
    .prepare(
      `INSERT INTO recording_events (recording_id, stage_name, level, message, created_at) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(id, stage, level, message, isoNow());

const setStages = (
  db: StudioDatabase,
  id: string,
  until: string,
  state: 'succeeded' | 'failed' | 'running',
) => {
  const limit = STAGE_NAMES.indexOf(until as (typeof STAGE_NAMES)[number]);

  db.prepare(
    `UPDATE stages SET status = 'succeeded', attempt = 1, started_at = ?, finished_at = ? WHERE recording_id = ? AND ordinal < ?`,
  ).run(isoNow(), isoNow(), id, limit);
  const lease =
    state === 'running'
      ? ['demo-worker', new Date(Date.now() + 3_600_000).toISOString()]
      : [null, null];

  db.prepare(
    `UPDATE stages SET status = ?, attempt = 1, started_at = ?, lease_owner = ?, lease_expires_at = ?, heartbeat_at = ?,
       error_json = ? WHERE recording_id = ? AND ordinal = ?`,
  ).run(
    state,
    new Date(Date.now() - 95_000).toISOString(),
    lease[0],
    lease[1],
    isoNow(),
    state === 'failed'
      ? JSON.stringify({ code: 'invalid_input', message: 'camera has no video stream' })
      : null,
    id,
    limit,
  );
};

const seed = () => {
  const db = openDatabase(path);

  migrate(db);
  db.exec('DELETE FROM recordings');
  const make = (title: string, speaker: string, profile: string) => {
    const recording = createRecording(db, {
      input: base(title, speaker, profile),
      createdBy: 'demo@example.test',
    });

    startUpload(db, recording.id);
    submitForProcessing(db, recording.id, { pipelineVersion: 'demo', maxAttempts: 2 });

    return recording.id;
  };
  const live = make('Jak jsem postavil meteostanici z ESP32', 'Jana Nováková', 'camera_mic_screen');

  setStages(db, live, 'transcript', 'running');
  db.prepare(`UPDATE recordings SET status = 'PROCESSING' WHERE id = ?`).run(live);
  db.prepare(
    `UPDATE stages SET progress_json = ? WHERE recording_id = ? AND name = 'transcript'`,
  ).run(JSON.stringify({ completed: 610, total: 2700, unit: 'seconds' }), live);
  for (const [stage, message] of [
    ['ingest', 'succeeded'],
    ['probe', 'camera 46:12, microphone 45:03, screen 44:58'],
    ['audio', 'normalized to -14.0 LUFS, delay compensated 27 ms'],
    ['sync', 'camera offset 1.504 s, drift 41 ppm, confidence high'],
    ['transcript', 'started (attempt 1)'],
  ] as const) {
    event(db, live, stage, 'info', message);
  }

  const review = make('3D tisk bez nervů', 'Petr Dvořák', 'camera_mic');

  setStages(db, review, 'review', 'succeeded');
  db.prepare(
    `UPDATE stages SET status = 'pending', attempt = 0 WHERE recording_id = ? AND name = 'review'`,
  ).run(review);
  db.prepare(`UPDATE recordings SET status = 'AWAITING_REVIEW' WHERE id = ?`).run(review);
  event(db, review, 'review', 'info', 'waiting for an organizer');
  // Reel candidates as the previews stage stores them (no preview clips in the demo).
  const candidates = [
    ['Proč se tisk odlepuje od podložky', 'Tohle vám ušetří hodiny.', 312.4, 1],
    ['Kalibrace za dvě minuty', 'Jeden šroubek, žádná věda.', 1288.0, 1],
    ['Nejhorší filament, co jsem koupil', 'Levný není vždycky levný.', 2051.7, 0],
  ] as const;

  for (const [position, [title, hook, start, selected]] of candidates.entries()) {
    db.prepare(
      `INSERT INTO highlights (recording_id, id, position, slug, title, hook, start, "end",
         selected, preview_key, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)`,
    ).run(
      review,
      `H0${position + 1}`,
      position,
      `pasaz-${position + 1}`,
      title,
      hook,
      start,
      start + 42.5,
      selected,
      isoNow(),
    );
  }

  const failed = make('Homelab na Raspberry Pi', 'Eva Malá', 'single_video');

  setStages(db, failed, 'probe', 'failed');
  db.prepare(`UPDATE recordings SET status = 'FAILED' WHERE id = ?`).run(failed);
  event(db, failed, 'probe', 'error', 'invalid_input: camera has no video stream');
  db.close();
  process.stdout.write(`seeded; live recording ${live}\n`);
};

const simulate = async () => {
  const db = openDatabase(path);

  for (;;) {
    const running = db
      .prepare(
        `SELECT s.id, s.recording_id, s.name, s.ordinal, s.progress_json FROM stages s
         JOIN recordings r ON r.id = s.recording_id WHERE s.status = 'running' AND r.status = 'PROCESSING' LIMIT 1`,
      )
      .get() as
      | {
          id: string;
          recording_id: string;
          name: string;
          ordinal: number;
          progress_json: string | null;
        }
      | undefined;

    if (!running) {
      await sleep(1000);
      continue;
    }

    const progress = running.progress_json
      ? (JSON.parse(running.progress_json) as { completed: number; total: number; unit: string })
      : null;
    const measurable = ['transcript', 'proxy', 'previews'].includes(running.name);

    if (progress && progress.completed < progress.total) {
      progress.completed = Math.min(progress.total, progress.completed + 12);
      db.prepare(`UPDATE stages SET progress_json = ?, heartbeat_at = ? WHERE id = ?`).run(
        JSON.stringify(progress),
        isoNow(),
        running.id,
      );
    } else if (!progress && measurable) {
      db.prepare(`UPDATE stages SET progress_json = ? WHERE id = ?`).run(
        JSON.stringify({
          completed: 0,
          total: running.name === 'transcript' ? 2700 : 12,
          unit: running.name === 'transcript' ? 'seconds' : 'items',
        }),
        running.id,
      );
    } else if (progress || Math.random() < 0.08) {
      db.prepare(
        `UPDATE stages SET status = 'succeeded', finished_at = ?, lease_owner = NULL, lease_expires_at = NULL WHERE id = ?`,
      ).run(isoNow(), running.id);
      event(db, running.recording_id, running.name, 'info', 'succeeded');
      const next = db
        .prepare(
          `SELECT id, name FROM stages WHERE recording_id = ? AND ordinal > ? AND status = 'pending' ORDER BY ordinal LIMIT 1`,
        )
        .get(running.recording_id, running.ordinal) as { id: string; name: string } | undefined;

      if (!next || next.name === 'review') {
        db.prepare(`UPDATE recordings SET status = 'AWAITING_REVIEW' WHERE id = ?`).run(
          running.recording_id,
        );
        event(db, running.recording_id, 'review', 'info', 'waiting for an organizer');
      } else {
        db.prepare(
          `UPDATE stages SET status = 'running', attempt = 1, started_at = ?, heartbeat_at = ?, lease_owner = 'demo-worker',
             lease_expires_at = ? WHERE id = ?`,
        ).run(isoNow(), isoNow(), new Date(Date.now() + 3_600_000).toISOString(), next.id);
        event(db, running.recording_id, next.name, 'info', 'started (attempt 1)');
      }
    }

    await sleep(1000);
  }
};

if (process.argv[2] === 'seed') {
  seed();
} else if (process.argv[2] === 'simulate') {
  void simulate().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  throw new Error('usage: demo.ts seed|simulate');
}
