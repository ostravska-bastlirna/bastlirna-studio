import { renderToStaticMarkup } from 'react-dom/server';

import { RECORDING_STATUSES } from '@studio/contracts';
import type { GalleryView, StudioOverview } from '@studio/db';

import messages from '@/messages/cs.json';
import { StudioOverviewPanel } from '@/components/recordings/studio-overview';

import { GalleryResults } from '../gallery-results';

jest.mock('next-intl', () => ({
  useTranslations: (namespace: string) => {
    const lookup = (key: string) =>
      `${namespace}.${key}`
        .split('.')
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown> | undefined)?.[part],
          messages,
        );
    const translate = (key: string, values: Record<string, unknown> = {}) =>
      String(lookup(key)).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
    translate.has = (key: string) => lookup(key) !== undefined;
    return translate;
  },
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));

const overview: StudioOverview = {
  recordings: Object.fromEntries(
    RECORDING_STATUSES.map((status) => [status, status === 'QUEUED' ? 55 : 0]),
  ) as StudioOverview['recordings'],
  storage: {
    totalBytes: 4096,
    originalBytes: 2048,
    outputBytes: 1024,
    previewBytes: 1024,
    artifactCount: 3,
  },
  worker: { state: 'ready', reasons: [], seenAt: null },
};

test('shows disk availability separately from Studio media and global recording counts', () => {
  const html = renderToStaticMarkup(
    <StudioOverviewPanel
      overview={{
        ...overview,
        disk: { totalBytes: 102400, usedBytes: 61440, availableBytes: 35840, reservedBytes: 5120 },
      }}
    />,
  );
  expect(html).toContain('35 KiB');
  expect(html).toContain('60 KiB');
  expect(html).toContain('4 KiB');
  expect(html).toContain('55');
  expect(html).toContain('aria-valuenow="65"');
  expect(html).toContain('href="/gallery"');
});
test('does not invent disk capacity when the measurement is unavailable', () => {
  const html = renderToStaticMarkup(<StudioOverviewPanel overview={{ ...overview, disk: null }} />);
  expect(html).toContain('Kapacitu disku teď nelze zjistit.');
  expect(html).not.toContain('role="meter"');
});

const gallery: GalleryView = {
  total: 15,
  page: 2,
  pages: 3,
  query: 'ESP32 & 100%',
  recordings: [
    {
      id: 'REC',
      title: 'Meteostanice',
      speaker: 'Jana',
      eventName: 'Bastlírna',
      eventDate: '2026-12-03',
      outputs: [
        {
          id: 'ART',
          kind: 'reel',
          objectKey: 'recordings/REC/outputs/reel.mp4',
          fileName: 'reel.mp4',
          sizeBytes: 1000,
          contentType: 'video/mp4',
          createdAt: '2026-12-03T10:00:00Z',
        },
      ],
    },
  ],
};
test('renders playable final output, folded files and encoded search-preserving pagination', () => {
  const html = renderToStaticMarkup(
    <GalleryResults
      gallery={{
        ...gallery,
        recordings: gallery.recordings.map((recording) => ({
          ...recording,
          outputs: [
            ...recording.outputs,
            {
              objectKey: 'recordings/REC/outputs/chapters.txt',
              sizeBytes: 2,
              createdAt: '2026-12-03T10:00:00Z',
              id: 'META',
              kind: 'metadata',
              contentType: 'text/plain',
              fileName: 'chapters.txt',
            },
          ],
        })),
      }}
    />,
  );
  expect(html).toContain('src="/api/recordings/REC/artifacts/ART"');
  expect(html).toContain('Celá obrazovka');
  expect(html).toContain('Soubory ke stažení (2)');
  expect(html).toContain('href="/api/recordings/REC/artifacts/archive?final=1"');
  expect(html).toContain('<details');
  expect(html).not.toContain('<details open');
  expect(html).toContain('q=ESP32+%26+100%25&amp;page=3');
  expect(html).toContain('href="/recordings/REC"');
});
test('explains an empty gallery instead of rendering broken players', () => {
  const html = renderToStaticMarkup(
    <GalleryResults gallery={{ total: 0, page: 1, pages: 1, query: '', recordings: [] }} />,
  );
  expect(html).toContain('Zatím tu nejsou hotové výstupy.');
  expect(html).not.toContain('<video');
});

test('does not round almost-full capacity up to completely full while space remains', () => {
  const html = renderToStaticMarkup(
    <StudioOverviewPanel
      overview={{
        ...overview,
        disk: { totalBytes: 1000, usedBytes: 999, availableBytes: 1, reservedBytes: 0 },
      }}
    />,
  );
  expect(html).toContain('aria-valuenow="99.9"');
});
