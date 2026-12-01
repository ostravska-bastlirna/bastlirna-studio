/* global self, caches, Request, Response, fetch -- service worker scope */
// Studio service worker: makes the app installable and shows a static page when the
// network is gone. It never caches pages, API responses or media: everything behind
// Cloudflare Access stays live and private. Bump VERSION when offline.html changes.
const VERSION = 'v1';
const CACHE = `studio-offline-${VERSION}`;
const OFFLINE_URL = '/offline.html';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE_URL, { cache: 'reload' })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();

      await Promise.all(
        names
          .filter((name) => name.startsWith('studio-') && name !== CACHE)
          .map((name) => caches.delete(name)),
      );

      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable();
      }

      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  // Only page navigations; uploads, the live stream and file downloads go straight
  // to the network without the worker in the way.
  if (event.request.mode !== 'navigate') {
    return;
  }

  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;

        return preloaded ?? (await fetch(event.request));
      } catch {
        const offline = await caches.match(OFFLINE_URL);

        return offline ?? Response.error();
      }
    })(),
  );
});
