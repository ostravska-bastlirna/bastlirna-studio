import { renderToStaticMarkup } from 'react-dom/server';

import type { HighlightView } from '@studio/db';

import messages from '@/messages/cs.json';

import { ReelPicker } from '../reel-picker';

// next-intl ships ESM only; a minimal translator over the real Czech messages.
jest.mock('next-intl', () => ({
  useTranslations:
    (namespace?: string) =>
    (key: string, values: Record<string, unknown> = {}) => {
      const text = (namespace ? `${namespace}.${key}` : key)
        .split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], messages);

      return String(text).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
    },
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/app/recordings/[id]/actions', () => ({ selectHighlightAction: jest.fn() }));

const candidate = (id: string, selected: boolean, previewArtifactId: string | null) =>
  ({
    id,
    slug: `pasaz-${id}`,
    title: `Pasáž ${id}`,
    hook: 'Hook',
    start: 312.4,
    end: 3754.9,
    selected,
    previewArtifactId,
    updatedBy: selected ? null : 'org@example.test',
  }) satisfies HighlightView;

const render = (highlights: HighlightView[], editable: boolean) =>
  renderToStaticMarkup(
    <ReelPicker recordingId="REC" highlights={highlights} editable={editable} />,
  );

describe('ReelPicker', () => {
  it('shows each candidate with its state in text, preview and toggle', () => {
    const html = render([candidate('H01', true, 'ART1'), candidate('H02', false, null)], true);

    expect(html).toContain('k exportu 1 z 2 návrhů');
    expect(html).toContain('[vybráno]');
    expect(html).toContain('[nevybráno]');
    expect(html).toContain('src="/api/recordings/REC/artifacts/ART1"');
    expect(html).toContain('Náhled není k dispozici.');
    expect(html).toContain('Celá obrazovka');
    expect(html).toContain('playsInline=""');
    expect(html).toContain('5:12–1:02:35');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('Nevybírat');
    expect(html).toContain('poslední změna: org@example.test');
  });

  it('is read-only outside review and absent without candidates', () => {
    const html = render([candidate('H01', true, null)], false);

    expect(html).toContain('Výběr jde měnit jen během kontroly.');
    expect(html).not.toContain('<button');
    expect(render([], true)).toBe('');
  });

  it('explains a montage as one output with separate source ranges and offers completed revisions', () => {
    const item: HighlightView = {
      ...candidate('H01', true, null),
      segments: [
        { startSentenceId: 'S0001', endSentenceId: 'S0002', start: 10, end: 25 },
        { startSentenceId: 'S0010', endSentenceId: 'S0011', start: 100, end: 120 },
      ],
      captionCues: [{ start: 0, end: 2, text: 'Titulek.' }],
    };
    const html = renderToStaticMarkup(
      <ReelPicker
        recordingId="REC"
        highlights={[item]}
        editable={false}
        revisionAllowed
        reelMode="montage"
      />,
    );
    expect(html).toContain('k exportu 1 z 1 návrhů');
    expect(html).toContain('výsledná délka 35 s');
    expect(html).toContain('0:10–0:25, 1:40–2:00');
    expect(html).toContain('Upravit titulky');
    expect(html).toContain('Obnovit náhledy a výběr');
  });
});
