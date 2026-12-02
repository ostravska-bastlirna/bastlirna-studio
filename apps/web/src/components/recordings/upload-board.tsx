'use client';

import { useEffect, useId, useRef, useState, useTransition, type DragEvent } from 'react';

import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';

import { ROLE_EXTENSIONS, type UploadRole } from '@studio/contracts';
import type { UploadProblem, UploadView } from '@studio/db';

import {
  removeUploadAction,
  submitUploadsAction,
  type SubmitState,
} from '@/app/recordings/[id]/upload/actions';
import { BlockProgress } from '@/components/ui/block-progress';
import { Button } from '@/components/ui/button';

import { remainingMs, remainingText } from './upload-eta';
import {
  addUploads,
  forgetUpload,
  type LocalState,
  type LocalUpload,
  type UploadNote,
  pauseUpload,
  removeUpload,
  resumeUpload,
  useRecordingUploads,
} from './upload-store';

const VERIFY_POLL_MS = 1500;

export type Row = {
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
  note: UploadNote | null;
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
  const local = useRecordingUploads(recordingId);
  const [submitState, setSubmitState] = useState<SubmitState>(null);
  const [submitting, startSubmit] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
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
    for (const upload of uploads) {
      const key = rowKey(upload.role, upload.part);

      if (local[key]?.state === 'verifying' && upload.status !== 'uploading') {
        forgetUpload(recordingId, key);
      }
    }
  }, [uploads, local, recordingId]);

  // A failed part may carry a server reason (rejection); fetch it.
  const failedKeys = Object.values(local)
    .filter((item) => item.state === 'failed')
    .map((item) => item.key)
    .join(',');

  useEffect(() => {
    if (failedKeys) {
      router.refresh();
    }
  }, [failedKeys, router]);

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
      recordingId,
      role,
      part,
      file,
      state: 'queued' as const,
      sent: 0,
      speed: null,
      error: null,
    }));

    addUploads(created);
  };

  const remove = async (row: Row) => {
    const terminated = await removeUpload(recordingId, row.key);

    if (row.serverId && !terminated) {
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
        note: null,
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
        note: item.note ?? null,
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
    <div className="flex flex-col gap-6 sm:gap-10">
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
          onPause={pauseUpload}
          onResume={resumeUpload}
          onRemove={(row) => void remove(row)}
        />
      ))}

      <section className="flex flex-col gap-4 border-t border-line pt-4 sm:pt-6" aria-live="polite">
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
  onPause: (item: LocalUpload) => void;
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
    <section className="flex flex-col gap-3 sm:gap-4" aria-labelledby={`role-${role}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id={`role-${role}`}
          className="text-xl font-medium tracking-[-0.04em] lowercase sm:text-2xl"
        >
          <span className={`mr-3 text-sm ${done ? 'text-azure' : 'text-muted'}`}>
            {done ? '[ok]' : '[ ]'}
          </span>
          {t(`roles.${role}`)}
        </h2>
        <p className="hidden text-xs text-muted sm:block">{t(`roleHints.${role}`)}</p>
      </div>

      <div
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
        className={`flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:border sm:border-dashed sm:px-4 sm:py-5 ${over ? 'border-azure bg-surface' : 'border-line'}`}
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
        <p className="hidden text-xs text-muted sm:block">
          {t('drop')}. {t('parts')}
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

type Translate = ReturnType<typeof useTranslations<'upload'>>;

type ConfirmRemoveProps = { row: Row; onConfirm: () => void };

/**
 * Removing a part deletes what already reached the server and cannot be undone, so it
 * asks first. Cancel has focus; Escape or a click on the backdrop keeps the part.
 */
export const ConfirmRemove = ({ row, onConfirm }: ConfirmRemoveProps) => {
  const t = useTranslations('upload');
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const running = row.state === 'uploading' || row.state === 'queued';

  return (
    <>
      <Button tone="quiet" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        {t('remove')}
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        onClick={(event) => {
          // A click on the backdrop lands on the dialog element itself.
          if (event.target === event.currentTarget) {
            event.currentTarget.close();
          }
        }}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] border border-amber bg-ground p-0 text-ink backdrop:bg-ground/80"
      >
        <div className="flex flex-col gap-4 px-4 py-4">
          <h2 id={titleId} className="text-base font-medium">
            {t('confirmRemove.title', { part: row.part })}
          </h2>
          <p className="text-sm text-muted">
            {row.sent > 0
              ? t('confirmRemove.withData', { sent: formatBytes(row.sent) })
              : t('confirmRemove.empty')}
            {running ? ` ${t('confirmRemove.running')}` : ''}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button tone="quiet" autoFocus onClick={() => dialog.current?.close()}>
              {t('confirmRemove.cancel')}
            </Button>
            <Button
              tone="quiet"
              className="border-amber text-amber hover:border-amber hover:text-ink"
              onClick={() => {
                dialog.current?.close();
                onConfirm();
              }}
            >
              {t('confirmRemove.confirm')}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
};

/** What a running upload is waiting for, in the organizer's words. */
const noteText = (t: Translate, note: UploadNote) => {
  switch (note.kind) {
    case 'retrying':
      return t('notes.retrying', {
        reason:
          note.status > 0
            ? t('notes.reasonStatus', { status: note.status })
            : t('notes.reasonNetwork'),
        attempt: note.attempt,
        max: note.max,
        seconds: Math.round(note.delayMs / 1000),
      });
    case 'stalled':
      return t('notes.stalled', { seconds: Math.round(note.sinceMs / 1000) });
    default:
      return t(`notes.${note.kind}`);
  }
};

type UploadRowProps = {
  row: Row;
  onPause: (item: LocalUpload) => void;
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
            row.state === 'uploading'
              ? remainingText(t, remainingMs(row.size, row.sent, row.speed))
              : null,
          ]
            .filter(Boolean)
            .join('  '),
        };

  return (
    <li className="flex flex-col gap-2 border-b border-line py-3 sm:gap-3 sm:py-4">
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

      {row.note && (row.state === 'uploading' || row.state === 'queued') ? (
        <p role="status" className="text-xs text-amber">
          {noteText(t, row.note)}
        </p>
      ) : null}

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
        {local && row.state === 'uploading' ? (
          <Button tone="quiet" onClick={() => onPause(local)}>
            {t('pause')}
          </Button>
        ) : null}
        {local && (row.state === 'paused' || row.state === 'failed') ? (
          <Button tone="quiet" onClick={() => onResume(local)}>
            {row.state === 'failed' ? t('retry') : t('resume')}
          </Button>
        ) : null}
        {row.state !== 'verifying' ? (
          <ConfirmRemove row={row} onConfirm={() => onRemove(row)} />
        ) : null}
      </div>
    </li>
  );
};
