'use client';

import { useCallback, useEffect, useRef, useState, useTransition, type DragEvent } from 'react';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { Upload, type DetailedError } from 'tus-js-client';

import { ROLE_EXTENSIONS, type UploadRole } from '@studio/contracts';
import type { UploadProblem, UploadView } from '@studio/db';

import {
  removeUploadAction,
  submitUploadsAction,
  type SubmitState,
} from '@/app/recordings/[id]/upload/actions';
import { BlockProgress } from '@/components/ui/block-progress';
import { Button } from '@/components/ui/button';

import { errorCode, resumesAutomatically } from './upload-errors';

const CHUNK_BYTES = 50 * 1024 * 1024;
// Reset after every chunk that gets through, so this only bounds one stalled chunk.
const RETRY_DELAYS = [0, 1000, 3000, 5000, 10_000, 20_000, 30_000, 60_000, 60_000];
const VERIFY_POLL_MS = 1500;

type LocalState = 'queued' | 'uploading' | 'paused' | 'verifying' | 'failed';

type LocalUpload = {
  key: string;
  role: UploadRole;
  part: number;
  file: File;
  state: LocalState;
  sent: number;
  speed: number | null;
  error: string | null;
};

type Row = {
  key: string;
  role: UploadRole;
  part: number;
  fileName: string;
  size: number;
  state: LocalState | 'uploaded' | 'rejected';
  sent: number;
  speed: number | null;
  reason: string | null;
  local: LocalUpload | null;
  serverId: string | null;
};

type UploadBoardProps = {
  recordingId: string;
  roles: UploadRole[];
  uploads: UploadView[];
  problems: UploadProblem[];
  enabled: boolean;
  maxBytes: number;
};

const units = ['B', 'kB', 'MB', 'GB', 'TB'];
const number = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 1 });

export const formatBytes = (bytes: number) => {
  let value = bytes;
  let unit = 0;

  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }

  return `${number.format(value)} ${units[unit]}`;
};

const byName = (a: File, b: File) => a.name.localeCompare(b.name, 'cs', { numeric: true });

const rowKey = (role: UploadRole, part: number) => `${role}-${part}`;

/** Lowest free part numbers, reusing the part of an unfinished upload of the same file. */
export const assignParts = (
  files: File[],
  taken: { part: number; fileName: string; size: number; unfinished: boolean }[],
): { file: File; part: number }[] => {
  const used = new Set(taken.map((item) => item.part));
  const result: { file: File; part: number }[] = [];
  const rest: File[] = [];

  for (const file of [...files].sort(byName)) {
    const resume = taken.find(
      (item) => item.unfinished && item.fileName === file.name && item.size === file.size,
    );

    if (resume && !result.some((item) => item.part === resume.part)) {
      result.push({ file, part: resume.part });
    } else {
      rest.push(file);
    }
  }

  let next = 1;

  for (const file of rest) {
    while (used.has(next) || result.some((item) => item.part === next)) {
      next += 1;
    }

    result.push({ file, part: next });
    next += 1;
  }

  return result.sort((a, b) => a.part - b.part);
};

export const UploadBoard = ({
  recordingId,
  roles,
  uploads,
  problems,
  enabled,
  maxBytes,
}: UploadBoardProps) => {
  const t = useTranslations('upload');
  const router = useRouter();
  const [local, setLocal] = useState<Record<string, LocalUpload>>({});
  const [submitState, setSubmitState] = useState<SubmitState>(null);
  const [submitting, startSubmit] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const clients = useRef(new Map<string, Upload>());
  const samples = useRef(new Map<string, { at: number; sent: number }>());

  const update = useCallback((key: string, change: Partial<LocalUpload>) => {
    setLocal((current) =>
      current[key] ? { ...current, [key]: { ...current[key], ...change } } : current,
    );
  }, []);

  // A finished part is checked by the server (post-finish hook); refresh until it reports.
  const verifying = Object.values(local).some((item) => item.state === 'verifying');

  useEffect(() => {
    if (!verifying) {
      return undefined;
    }

    const timer = setInterval(() => router.refresh(), VERIFY_POLL_MS);

    return () => clearInterval(timer);
  }, [verifying, router]);

  // Drop local entries the server has finished with.
  useEffect(() => {
    setLocal((current) => {
      const next = { ...current };
      let changed = false;

      for (const upload of uploads) {
        const key = rowKey(upload.role, upload.part);

        if (next[key]?.state === 'verifying' && upload.status !== 'uploading') {
          Reflect.deleteProperty(next, key);
          clients.current.delete(key);
          changed = true;
        }
      }

      return changed ? next : current;
    });
  }, [uploads]);

  const active = Object.values(local).some(
    (item) => item.state === 'uploading' || item.state === 'queued',
  );

  useEffect(() => {
    if (!active) {
      return undefined;
    }

    const warn = (event: BeforeUnloadEvent) => event.preventDefault();

    window.addEventListener('beforeunload', warn);

    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

  // Phones stop the network when the screen locks; keep it on while files are sent.
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) {
      return undefined;
    }

    let lock: WakeLockSentinel | null = null;
    let released = false;
    const acquire = () => {
      if (document.visibilityState !== 'visible' || (lock && !lock.released)) {
        return;
      }

      navigator.wakeLock
        .request('screen')
        .then((sentinel) => {
          lock = sentinel;

          if (released) {
            void sentinel.release();
          }
        })
        .catch(() => {
          // Denied (battery saver, permissions policy): uploads still resume on return.
        });
    };

    acquire();
    document.addEventListener('visibilitychange', acquire);

    return () => {
      released = true;
      document.removeEventListener('visibilitychange', acquire);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);

  const start = useCallback(
    (item: LocalUpload) => {
      const upload = new Upload(item.file, {
        endpoint: '/files/',
        chunkSize: CHUNK_BYTES,
        retryDelays: RETRY_DELAYS,
        removeFingerprintOnSuccess: true,
        metadata: {
          recordingId,
          role: item.role,
          part: String(item.part),
          filename: item.file.name,
          filetype: item.file.type || 'application/octet-stream',
        },
        onProgress: (sent) => {
          const now = performance.now();
          const previous = samples.current.get(item.key);
          const speed =
            previous && now - previous.at > 0
              ? ((sent - previous.sent) / (now - previous.at)) * 1000
              : null;

          if (!previous || now - previous.at > 1000) {
            samples.current.set(item.key, { at: now, sent });
          }

          update(item.key, { sent, state: 'uploading', ...(speed === null ? {} : { speed }) });
        },
        onSuccess: () => {
          update(item.key, { state: 'verifying', sent: item.file.size, speed: null });
          router.refresh();
        },
        onError: (error) => {
          update(item.key, { state: 'failed', error: errorCode(error), speed: null });
          router.refresh();
        },
        onShouldRetry: (error) => {
          const status = (error as DetailedError).originalResponse?.getStatus() ?? 0;

          // Server rejections (4xx) do not get better by retrying; network errors do.
          return status === 0 || status === 409 || status === 423 || status >= 500;
        },
      });

      clients.current.set(item.key, upload);
      update(item.key, { state: 'uploading', error: null });
      void upload.findPreviousUploads().then((previous) => {
        if (previous[0]) {
          upload.resumeFromPreviousUpload(previous[0]);
        }

        upload.start();
      });
    },
    [recordingId, router, update],
  );

  // A dropped connection resumes from tusd's offset once the page is back and online.
  const localRef = useRef(local);

  useEffect(() => {
    localRef.current = local;
  }, [local]);

  useEffect(() => {
    const resumeDropped = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) {
        return;
      }

      for (const item of Object.values(localRef.current)) {
        if (item.state === 'failed' && resumesAutomatically(item.error)) {
          start(item);
        }
      }
    };

    document.addEventListener('visibilitychange', resumeDropped);
    window.addEventListener('online', resumeDropped);

    return () => {
      document.removeEventListener('visibilitychange', resumeDropped);
      window.removeEventListener('online', resumeDropped);
    };
  }, [start]);

  const add = (role: UploadRole, files: File[]) => {
    setNotice(null);
    const allowed = Object.keys(ROLE_EXTENSIONS[role]);
    const accepted = files.filter((file) => {
      const extension = file.name.split('.').pop()?.toLowerCase() ?? '';

      return allowed.includes(extension) && file.size > 0 && file.size <= maxBytes;
    });

    if (accepted.length < files.length) {
      setNotice(t('rejections.unsupported_extension'));
    }

    const taken = [
      ...uploads
        .filter((upload) => upload.role === role)
        .map((upload) => ({
          part: upload.part,
          fileName: upload.fileName,
          size: upload.sizeBytes,
          unfinished: upload.status === 'uploading' && !local[rowKey(role, upload.part)],
        })),
      ...Object.values(local)
        .filter((item) => item.role === role)
        .map((item) => ({
          part: item.part,
          fileName: item.file.name,
          size: item.file.size,
          unfinished: false,
        })),
    ].filter(
      // A part being resumed is free for the same file only.
      (item, index, all) => all.findIndex((other) => other.part === item.part) === index,
    );
    const assigned = assignParts(accepted, taken);
    const created = assigned.map(({ file, part }) => ({
      key: rowKey(role, part),
      role,
      part,
      file,
      state: 'queued' as const,
      sent: 0,
      speed: null,
      error: null,
    }));

    setLocal((current) => ({
      ...current,
      ...Object.fromEntries(created.map((item) => [item.key, item])),
    }));
    created.forEach(start);
  };

  const pause = (key: string) => {
    void clients.current.get(key)?.abort();
    update(key, { state: 'paused', speed: null });
  };

  const resume = (item: LocalUpload) => {
    const client = clients.current.get(item.key);

    if (client && item.state === 'paused') {
      update(item.key, { state: 'uploading' });
      client.start();
    } else {
      start(item);
    }
  };

  const remove = async (row: Row) => {
    const client = clients.current.get(row.key);

    if (client) {
      // Terminates the tus upload; the pre-terminate hook removes the part.
      await client.abort(true).catch(() => undefined);
      clients.current.delete(row.key);
    }

    setLocal((current) => {
      const next = { ...current };

      Reflect.deleteProperty(next, row.key);

      return next;
    });

    if (row.serverId && !client) {
      const result = await removeUploadAction(recordingId, row.serverId);

      if (result?.error) {
        setNotice(t(`rejections.${result.error}`));
      }
    }

    router.refresh();
  };

  const rows = (role: UploadRole): Row[] => {
    const merged = new Map<string, Row>();

    for (const upload of uploads.filter((item) => item.role === role)) {
      const key = rowKey(role, upload.part);

      merged.set(key, {
        key,
        role,
        part: upload.part,
        fileName: upload.fileName,
        size: upload.sizeBytes,
        // Unfinished on the server without a local upload: paused until the file is chosen again.
        state: upload.status === 'uploading' ? 'paused' : (upload.status as Row['state']),
        sent: upload.status === 'uploaded' ? upload.sizeBytes : 0,
        speed: null,
        reason: upload.statusReason,
        local: null,
        serverId: upload.id,
      });
    }

    for (const item of Object.values(local).filter((entry) => entry.role === role)) {
      const server = merged.get(item.key);

      merged.set(item.key, {
        key: item.key,
        role,
        part: item.part,
        fileName: item.file.name,
        size: item.file.size,
        state: item.state,
        sent: item.sent,
        speed: item.speed,
        reason: item.error,
        local: item,
        serverId: server?.serverId ?? null,
      });
    }

    return [...merged.values()].sort((a, b) => a.part - b.part);
  };

  const all = roles.flatMap(rows);
  const busy = all.some((row) => !['uploaded'].includes(row.state));
  const missing = roles.filter((role) => !all.some((row) => row.role === role));
  const ready = enabled && !busy && missing.length === 0;
  const serverProblems = submitState && 'problems' in submitState ? submitState.problems : problems;

  const submit = () =>
    startSubmit(async () => {
      setSubmitState(await submitUploadsAction(recordingId));
      router.refresh();
    });

  return (
    <div className="flex flex-col gap-10">
      {notice ? (
        <p role="alert" className="max-w-[70ch] border border-amber px-4 py-3 text-sm text-amber">
          {notice}
        </p>
      ) : null}

      {roles.map((role) => (
        <RoleSlot
          key={role}
          role={role}
          rows={rows(role)}
          enabled={enabled}
          onFiles={(files) => add(role, files)}
          onPause={pause}
          onResume={resume}
          onRemove={(row) => void remove(row)}
        />
      ))}

      <section className="flex flex-col gap-4 border-t border-line pt-6" aria-live="polite">
        {ready ? (
          <p className="text-sm text-azure">{t('ready')}</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm text-muted">
            {serverProblems.map((problem) => (
              <li key={`${problem.code}-${problem.role}-${'part' in problem ? problem.part : 0}`}>
                {t(`problems.${problem.code}`, {
                  role: t(`roles.${problem.role}`),
                  part: 'part' in problem ? problem.part : 0,
                })}
              </li>
            ))}
          </ul>
        )}
        <Button onClick={submit} disabled={!ready || submitting}>
          {submitting ? t('submitting') : t('submit')}
        </Button>
      </section>
    </div>
  );
};

type RoleSlotProps = {
  role: UploadRole;
  rows: Row[];
  enabled: boolean;
  onFiles: (files: File[]) => void;
  onPause: (key: string) => void;
  onResume: (item: LocalUpload) => void;
  onRemove: (row: Row) => void;
};

const RoleSlot = ({ role, rows, enabled, onFiles, onPause, onResume, onRemove }: RoleSlotProps) => {
  const t = useTranslations('upload');
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const accept = Object.keys(ROLE_EXTENSIONS[role])
    .map((extension) => `.${extension}`)
    .join(',');
  const done = rows.length > 0 && rows.every((row) => row.state === 'uploaded');

  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);

    if (enabled) {
      onFiles([...event.dataTransfer.files]);
    }
  };

  return (
    <section className="flex flex-col gap-4" aria-labelledby={`role-${role}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`role-${role}`} className="text-2xl font-medium tracking-[-0.04em] lowercase">
          <span className={`mr-3 text-sm ${done ? 'text-azure' : 'text-muted'}`}>
            {done ? '[ok]' : '[ ]'}
          </span>
          {t(`roles.${role}`)}
        </h2>
        <p className="text-xs text-muted">{t(`roleHints.${role}`)}</p>
      </div>

      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={`flex flex-col items-start gap-3 border border-dashed px-4 py-5 sm:flex-row sm:items-center ${over ? 'border-azure bg-surface' : 'border-line'}`}
      >
        <input
          ref={input}
          type="file"
          multiple
          accept={accept}
          disabled={!enabled}
          className="sr-only"
          id={`files-${role}`}
          onChange={(event) => {
            onFiles([...(event.target.files ?? [])]);
            event.target.value = '';
          }}
        />
        <Button tone="quiet" disabled={!enabled} onClick={() => input.current?.click()}>
          {t('choose')}
        </Button>
        <p className="text-xs text-muted">
          <span className="hidden sm:inline">{t('drop')}. </span>
          {t('parts')}
        </p>
      </div>

      {rows.length > 0 ? (
        <ol className="flex flex-col border-t border-line">
          {rows.map((row) => (
            <UploadRow
              key={row.key}
              row={row}
              onPause={onPause}
              onResume={onResume}
              onRemove={onRemove}
            />
          ))}
        </ol>
      ) : null}
    </section>
  );
};

type UploadRowProps = {
  row: Row;
  onPause: (key: string) => void;
  onResume: (item: LocalUpload) => void;
  onRemove: (row: Row) => void;
};

const UploadRow = ({ row, onPause, onResume, onRemove }: UploadRowProps) => {
  const t = useTranslations('upload');
  const { local } = row;
  const attention = row.state === 'rejected' || row.state === 'failed';
  const progress =
    row.state === 'verifying' || row.state === 'queued'
      ? undefined
      : {
          completed: row.sent,
          total: row.size,
          text: [
            t('bytes', { completed: formatBytes(row.sent), total: formatBytes(row.size) }),
            row.speed && row.state === 'uploading'
              ? t('speed', { speed: formatBytes(row.speed) })
              : null,
          ]
            .filter(Boolean)
            .join('  '),
        };

  return (
    <li className="flex flex-col gap-3 border-b border-line py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="flex min-w-0 items-baseline gap-3 text-sm">
          <span
            className={`shrink-0 text-xs ${attention ? 'text-amber' : row.state === 'uploaded' ? 'text-azure' : 'text-muted'}`}
          >
            {t(`tags.${row.state}`)}
          </span>
          <span className="shrink-0 text-muted">{t('part', { part: row.part })}</span>
          <span className="truncate text-ink">{row.fileName}</span>
        </p>
        <p className={`text-xs ${attention ? 'text-amber' : 'text-muted'}`}>
          {t(`state.${row.state}`)}
        </p>
      </div>

      {row.state === 'uploaded' ? null : (
        <BlockProgress
          label={`${t('part', { part: row.part })}: ${row.fileName}`}
          value={progress}
        />
      )}

      {!row.local && row.state === 'paused' ? (
        <p className="text-xs text-muted">{t('resumeHint')}</p>
      ) : null}

      {attention && row.reason ? (
        <p className="text-xs text-amber">
          {t.has(`rejections.${row.reason}`)
            ? t(`rejections.${row.reason}`)
            : t('rejections.unknown')}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {row.local && row.state === 'uploading' ? (
          <Button tone="quiet" onClick={() => onPause(row.key)}>
            {t('pause')}
          </Button>
        ) : null}
        {local && (row.state === 'paused' || row.state === 'failed') ? (
          <Button tone="quiet" onClick={() => onResume(local)}>
            {row.state === 'failed' ? t('retry') : t('resume')}
          </Button>
        ) : null}
        {row.state !== 'verifying' ? (
          <Button tone="quiet" onClick={() => onRemove(row)}>
            {t('remove')}
          </Button>
        ) : null}
      </div>
    </li>
  );
};
