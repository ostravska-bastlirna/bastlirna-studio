'use client';

import { useEffect, useState } from 'react';

import type { RecordingEventView, RecordingProgressView, WorkerHealthView } from '@studio/db';

export type StreamStatus = 'connecting' | 'live' | 'reconnecting';

type StreamState = {
  view: RecordingProgressView;
  events: RecordingEventView[];
  worker: WorkerHealthView;
  status: StreamStatus;
};

const MAX_EVENTS = 200;

/** Live state of one recording over SSE; the browser reconnects with Last-Event-ID. */
export const useRecordingStream = (
  initial: RecordingProgressView,
  initialEvents: RecordingEventView[],
  initialWorker: WorkerHealthView,
) => {
  const [state, setState] = useState<StreamState>({
    view: initial,
    events: initialEvents,
    worker: initialWorker,
    status: 'connecting',
  });

  useEffect(() => {
    const after = initialEvents.at(-1)?.id ?? 0;

    // A server refresh brings newer events; merge them so the stream can resume after them.
    setState((previous) => {
      const known = new Set(previous.events.map((item) => item.id));
      const fresh = initialEvents.filter((item) => !known.has(item.id));

      return fresh.length === 0
        ? previous
        : {
            ...previous,
            events: [...previous.events, ...fresh].sort((a, b) => a.id - b.id).slice(-MAX_EVENTS),
          };
    });
    const source = new EventSource(`/api/recordings/${initial.id}/stream?after=${after}`);

    const onSnapshot = (message: MessageEvent<string>) => {
      const view = JSON.parse(message.data) as RecordingProgressView;

      setState((previous) => ({ ...previous, view, status: 'live' }));
    };
    const onLog = (message: MessageEvent<string>) => {
      const event = JSON.parse(message.data) as RecordingEventView;

      setState((previous) =>
        previous.events.some((item) => item.id === event.id)
          ? previous
          : { ...previous, events: [...previous.events, event].slice(-MAX_EVENTS), status: 'live' },
      );
    };

    const onWorker = (message: MessageEvent<string>) => {
      const worker = JSON.parse(message.data) as WorkerHealthView;

      setState((previous) => ({ ...previous, worker, status: 'live' }));
    };

    source.addEventListener('snapshot', onSnapshot);
    source.addEventListener('log', onLog);
    source.addEventListener('worker', onWorker);
    source.onopen = () => setState((previous) => ({ ...previous, status: 'live' }));
    source.onerror = () => setState((previous) => ({ ...previous, status: 'reconnecting' }));

    return () => source.close();
  }, [initial.id, initialEvents]);

  return state;
};
