'use client';

import { useEffect } from 'react';

import {
  checkStalled,
  isActive,
  noteRunning,
  resumeDroppedUploads,
  useAllUploads,
} from './upload-store';

const WATCHDOG_MS = 5000;

/**
 * App-wide guard for uploads running in this tab, whatever page is open: warns before
 * the tab is closed, keeps a phone screen on (a locked phone stops the network) and
 * resumes dropped connections once the page is visible and online again. A watchdog
 * restarts uploads whose request hung, and every such moment is reported to the server
 * log.
 */
export const UploadKeeper = () => {
  const active = useAllUploads().some(isActive);

  useEffect(() => {
    if (!active) {
      return undefined;
    }

    const warn = (event: BeforeUnloadEvent) => event.preventDefault();

    window.addEventListener('beforeunload', warn);

    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);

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
          noteRunning('wake_lock_denied');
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

  useEffect(() => {
    const onVisibility = () => {
      const visible = document.visibilityState === 'visible';

      noteRunning(visible ? 'visible' : 'hidden');

      if (visible && navigator.onLine) {
        resumeDroppedUploads();
      }
    };
    const onOnline = () => {
      noteRunning('online');

      if (document.visibilityState === 'visible') {
        resumeDroppedUploads();
      }
    };
    const onOffline = () => noteRunning('offline');

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!active) {
      return undefined;
    }

    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        checkStalled();
      }
    }, WATCHDOG_MS);

    return () => clearInterval(timer);
  }, [active]);

  return null;
};
