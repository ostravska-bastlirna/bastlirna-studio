'use client';

import { useEffect } from 'react';

/**
 * Registers public/sw.js in production builds. Development skips it so hot reload
 * never goes through a worker; a worker left over from a production run is removed.
 */
export const ServiceWorker = () => {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) {
      return;
    }

    if (process.env.NODE_ENV !== 'production') {
      void navigator.serviceWorker
        .getRegistrations()
        .then((registrations) => Promise.all(registrations.map((r) => r.unregister())));

      return;
    }

    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Installability is optional; the app works the same without the worker.
    });
  }, []);

  return null;
};
