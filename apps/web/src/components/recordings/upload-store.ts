import { useMemo, useSyncExternalStore } from 'react';

import { Upload, type DetailedError } from 'tus-js-client';

import type { UploadRole } from '@studio/contracts';

import { reportUploadEvent } from './upload-report';
import { errorCode, resumesAutomatically } from './upload-errors';
import { smoothSpeed } from './upload-eta';

/**
 * Uploads in this browser tab, kept outside React components so they continue while
 * the organizer moves between pages. A reload or a closed tab still loses the File;
 * tusd keeps the offset and the same file picked again resumes there.
 *
 * Each upload carries a `note` saying what it is waiting for (a retry, the network, a
 * stalled connection), and every such change is reported to the server log.
 */

const CHUNK_BYTES = 50 * 1024 * 1024;
// Reset after every chunk that gets through, so this only bounds one stalled chunk.
export const RETRY_DELAYS = [0, 1000, 3000, 5000, 10_000, 20_000, 30_000, 60_000, 60_000];
/** No progress for this long: shown as stalled. */
export const STALL_NOTICE_MS = 20_000;
/**
 * No progress for this long: the request is treated as hung and restarted. tus-js-client
 * has no request timeout, so a connection a phone silently dropped would wait forever.
 */
export const STALL_RESTART_MS = 60_000;
/** Shortest window one speed sample is measured over. */
const SPEED_WINDOW_MS = 1000;

export type LocalState = 'queued' | 'uploading' | 'paused' | 'verifying' | 'failed';

export type UploadNote =
  | { kind: 'retrying'; attempt: number; max: number; delayMs: number; status: number }
  | { kind: 'stalled'; sinceMs: number }
  | { kind: 'restarting' }
  | { kind: 'offline' }
  | { kind: 'hidden' };

export type LocalUpload = {
  key: string;
  recordingId: string;
  role: UploadRole;
  part: number;
  file: File;
  state: LocalState;
  sent: number;
  speed: number | null;
  error: string | null;
  note?: UploadNote | null;
};

type Entries = Readonly<Record<string, LocalUpload>>;

const EMPTY: Entries = Object.freeze({});

let entries: Entries = EMPTY;
const listeners = new Set<() => void>();
const clients = new Map<string, Upload>();
const samples = new Map<string, { at: number; sent: number }>();
/** Last sign of life per upload: progress, or the end of a scheduled retry delay. */
const lastActivity = new Map<string, number>();
const attempts = new Map<string, number>();
const reportedDecile = new Map<string, number>();

const entryId = (recordingId: string, key: string) => `${recordingId}:${key}`;
const idOf = (item: LocalUpload) => entryId(item.recordingId, item.key);

const emit = () => {
  for (const listener of listeners) {
    listener();
  }
};

const patch = (id: string, change: Partial<LocalUpload>) => {
  const current = entries[id];

  if (!current) {
    return;
  }

  entries = { ...entries, [id]: { ...current, ...change } };
  emit();
};

export const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
};

export const getEntries = () => entries;

const getServerEntries = () => EMPTY;

export const isActive = (item: LocalUpload) =>
  item.state === 'uploading' || item.state === 'queued';

/** Every upload of this tab, for app-wide concerns (indicator, wake lock, leave warning). */
export const useAllUploads = (): LocalUpload[] => {
  const all = useSyncExternalStore(subscribe, getEntries, getServerEntries);

  return useMemo(() => Object.values(all), [all]);
};

/** Uploads of one recording, keyed by the board's row key. */
export const useRecordingUploads = (recordingId: string): Record<string, LocalUpload> => {
  const all = useSyncExternalStore(subscribe, getEntries, getServerEntries);

  return useMemo(
    () =>
      Object.fromEntries(
        Object.values(all)
          .filter((item) => item.recordingId === recordingId)
          .map((item) => [item.key, item]),
      ),
    [all, recordingId],
  );
};

const statusOf = (error: Error) => (error as DetailedError).originalResponse?.getStatus() ?? 0;

const report = (
  event: Parameters<typeof reportUploadEvent>[0],
  item: LocalUpload,
  extra: Parameters<typeof reportUploadEvent>[2] = {},
) => reportUploadEvent(event, item, extra);

export const startUpload = (item: LocalUpload, reason: 'started' | 'restarted' = 'started') => {
  const id = idOf(item);
  const upload = new Upload(item.file, {
    endpoint: '/files/',
    chunkSize: CHUNK_BYTES,
    retryDelays: RETRY_DELAYS,
    removeFingerprintOnSuccess: true,
    metadata: {
      recordingId: item.recordingId,
      role: item.role,
      part: String(item.part),
      filename: item.file.name,
      filetype: item.file.type || 'application/octet-stream',
    },
    onProgress: (sent) => {
      const now = performance.now();
      const previous = samples.get(id);
      let speed: number | null = null;

      // One sample per second at most, averaged: progress events come in bursts and a
      // raw rate would make the remaining time jump around.
      if (!previous || sent < previous.sent) {
        samples.set(id, { at: now, sent });
      } else if (now - previous.at >= SPEED_WINDOW_MS) {
        const sample = ((sent - previous.sent) / (now - previous.at)) * 1000;

        speed = smoothSpeed(entries[id]?.speed ?? null, sample);
        samples.set(id, { at: now, sent });
      }

      lastActivity.set(id, now);
      attempts.set(id, 0);
      patch(id, {
        sent,
        state: 'uploading',
        note: null,
        ...(speed === null ? {} : { speed }),
      });

      const decile = Math.floor((sent / Math.max(1, item.file.size)) * 10);

      if (decile > (reportedDecile.get(id) ?? 0)) {
        reportedDecile.set(id, decile);
        report('progress', { ...item, sent });
      }
    },
    onSuccess: () => {
      patch(id, { state: 'verifying', sent: item.file.size, speed: null, note: null });
      report('finished', { ...item, sent: item.file.size });
    },
    onError: (error) => {
      const code = errorCode(error);
      const current = entries[id] ?? item;

      patch(id, { state: 'failed', error: code, speed: null, note: null });
      report('failed', current, { status: statusOf(error), code });
    },
    onShouldRetry: (error) => {
      const status = statusOf(error);
      // Server rejections (4xx) do not get better by retrying; network errors do.
      const retry = status === 0 || status === 409 || status === 423 || status >= 500;

      if (retry) {
        const attempt = (attempts.get(id) ?? 0) + 1;
        const delayMs = RETRY_DELAYS[attempt - 1] ?? 0;
        const current = entries[id] ?? item;

        attempts.set(id, attempt);
        samples.delete(id);
        // The retry delay is waiting on purpose, not a stall.
        lastActivity.set(id, performance.now() + delayMs);
        patch(id, {
          note: { kind: 'retrying', attempt, max: RETRY_DELAYS.length, delayMs, status },
          speed: null,
        });
        report('retrying', current, { attempt, delayMs, status, code: errorCode(error) });
      }

      return retry;
    },
  });

  // Never two clients for one part: a second PATCH stream would fight over the offset.
  void clients.get(id)?.abort();
  clients.set(id, upload);
  samples.delete(id);
  lastActivity.set(id, performance.now());
  attempts.set(id, 0);
  entries = {
    ...entries,
    [id]: {
      ...item,
      state: 'uploading',
      error: null,
      speed: null,
      note: reason === 'restarted' ? { kind: 'restarting' } : null,
    },
  };
  emit();
  report(reason, item);

  void upload.findPreviousUploads().then((previous) => {
    if (clients.get(id) !== upload) {
      return;
    }

    if (previous[0]) {
      upload.resumeFromPreviousUpload(previous[0]);
    }

    upload.start();
  });
};

export const addUploads = (items: LocalUpload[]) => {
  for (const item of items) {
    startUpload(item);
  }
};

export const pauseUpload = (item: LocalUpload) => {
  void clients.get(idOf(item))?.abort();
  samples.delete(idOf(item));
  patch(idOf(item), { state: 'paused', speed: null, note: null });
  report('paused', item);
};

export const resumeUpload = (item: LocalUpload) => {
  const id = idOf(item);
  const client = clients.get(id);

  report('resumed', item);

  if (client && item.state === 'paused') {
    lastActivity.set(id, performance.now());
    samples.delete(id);
    patch(id, { state: 'uploading', speed: null });
    client.start();
  } else {
    startUpload(item);
  }
};

/** Stops and forgets a local upload; true when a tus client was terminated. */
export const removeUpload = async (recordingId: string, key: string): Promise<boolean> => {
  const id = entryId(recordingId, key);
  const client = clients.get(id);
  const item = entries[id];

  if (item) {
    report('removed', item);
  }

  if (client) {
    // Terminates the tus upload; the pre-terminate hook removes the part.
    await client.abort(true).catch(() => undefined);
    clients.delete(id);
  }

  forgetUpload(recordingId, key);

  return Boolean(client);
};

/** Drops the local entry once the server has taken over (verified or rejected). */
export const forgetUpload = (recordingId: string, key: string) => {
  const id = entryId(recordingId, key);

  if (!entries[id]) {
    return;
  }

  const next = { ...entries };

  Reflect.deleteProperty(next, id);
  clients.delete(id);
  samples.delete(id);
  lastActivity.delete(id);
  attempts.delete(id);
  reportedDecile.delete(id);
  entries = next;
  emit();
};

/** Restarts uploads whose connection dropped; tusd keeps the received offset. */
export const resumeDroppedUploads = () => {
  for (const item of Object.values(entries)) {
    if (item.state === 'failed' && resumesAutomatically(item.error)) {
      startUpload(item, 'restarted');
    }
  }
};

/** Marks running uploads with what the whole page is waiting for and reports it. */
export const noteRunning = (
  event: 'offline' | 'online' | 'hidden' | 'visible' | 'wake_lock_denied',
) => {
  const now = performance.now();

  for (const item of Object.values(entries).filter(isActive)) {
    const id = idOf(item);

    report(event, item);

    if (event === 'offline' || event === 'hidden') {
      samples.delete(id);
      patch(id, { note: { kind: event }, speed: null });
    } else if (event === 'online' || event === 'visible') {
      // Timers were throttled meanwhile; give the connection a fresh window.
      lastActivity.set(id, now);

      if (item.note?.kind === 'offline' || item.note?.kind === 'hidden') {
        patch(id, { note: null });
      }
    }
  }
};

/**
 * Watchdog, called every few seconds while the page is visible: shows uploads without
 * progress as stalled and restarts those that hung (resuming from tusd's offset).
 */
export const checkStalled = (now = performance.now()) => {
  for (const item of Object.values(entries)) {
    const id = idOf(item);
    const last = lastActivity.get(id);

    if (item.state !== 'uploading' || last === undefined || item.note?.kind === 'offline') {
      continue;
    }

    const idle = now - last;

    if (idle >= STALL_RESTART_MS) {
      report('stalled', item, { stalledMs: Math.round(idle) });
      startUpload(item, 'restarted');
    } else if (idle >= STALL_NOTICE_MS && item.note?.kind !== 'retrying') {
      samples.delete(id);
      patch(id, { note: { kind: 'stalled', sinceMs: Math.round(idle) }, speed: null });
    }
  }
};

/** Stop this tab's clients after deletion; storage cleanup is handled by the worker. */
export const stopRecordingUploads = async (recordingId: string): Promise<void> => {
  const stopping = Object.values(entries)
    .filter((item) => item.recordingId === recordingId)
    .map((item) => {
      const client = clients.get(idOf(item));
      forgetUpload(recordingId, item.key);
      return client?.abort().catch(() => undefined);
    });
  await Promise.all(stopping);
};
