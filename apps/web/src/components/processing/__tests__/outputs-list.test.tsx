import { renderToStaticMarkup } from 'react-dom/server';

import type { ArtifactView } from '@studio/db';

import messages from '@/messages/cs.json';

import { OutputsList } from '../outputs-list';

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

const artifact = (id: string, kind: string): ArtifactView => ({
  id,
  kind,
  objectKey: `recordings/REC/outputs/${id}.mp4`,
  fileName: `${id}.mp4`,
  sizeBytes: 1,
  contentType: 'video/mp4',
  createdAt: '2026-12-03T10:00:00Z',
});

test('offers fullscreen playback and downloads for the lecture and every final reel', () => {
  const html = renderToStaticMarkup(
    <OutputsList
      recordingId="REC"
      outputs={[
        artifact('LECTURE', 'lecture_video'),
        artifact('REEL1', 'reel'),
        artifact('REEL2', 'reel'),
      ]}
    />,
  );
  expect(html.match(/<video /g)).toHaveLength(3);
  expect(html.match(/>Celá obrazovka<\/button>/g)).toHaveLength(3);
  for (const id of ['LECTURE', 'REEL1', 'REEL2']) {
    expect(html).toContain(`src="/api/recordings/REC/artifacts/${id}"`);
    expect(html).toContain(`href="/api/recordings/REC/artifacts/${id}?download"`);
  }
});
