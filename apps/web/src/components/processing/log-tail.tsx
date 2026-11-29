'use client';

import { useEffect, useRef } from 'react';

import type { RecordingEventView } from '@studio/db';

type LogTailProps = {
  events: RecordingEventView[];
  empty: string;
  stageLabel: (name: string) => string;
};

const LEVEL: Record<RecordingEventView['level'], string> = {
  debug: 'text-muted',
  info: 'text-ink',
  warning: 'text-amber',
  error: 'text-amber',
};
const TAG: Record<RecordingEventView['level'], string> = {
  debug: '[..]',
  info: '[ok]',
  warning: '[!!]',
  error: '[chyba]',
};

// Fixed time zone: the server renders in UTC, organizers read Prague time.
const time = new Intl.DateTimeFormat('cs-CZ', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  timeZone: 'Europe/Prague',
});

/** Processing history, new lines revealed one by one and kept scrolled to the end. */
export const LogTail = ({ events, empty, stageLabel }: LogTailProps) => {
  const list = useRef<HTMLOListElement>(null);

  // Scroll only the log box to its newest line; never move the page.
  useEffect(() => {
    if (list.current) {
      list.current.scrollTop = list.current.scrollHeight;
    }
  }, [events.length]);

  if (events.length === 0) {
    return <p className="text-sm text-muted">{empty}</p>;
  }

  return (
    <ol
      ref={list}
      className="max-h-80 overflow-y-auto text-xs leading-relaxed"
      aria-live="polite"
      aria-relevant="additions"
    >
      {events.map((event) => (
        <li
          key={event.id}
          className={`grid animate-reveal grid-cols-[auto_auto_1fr] gap-x-3 ${LEVEL[event.level]}`}
        >
          <time className="text-muted" dateTime={event.createdAt}>
            {time.format(new Date(event.createdAt))}
          </time>
          <span>{TAG[event.level]}</span>
          <span className="break-words">
            {event.stageName ? (
              <span className="text-muted">{stageLabel(event.stageName)}: </span>
            ) : null}
            {event.message}
          </span>
        </li>
      ))}
    </ol>
  );
};
