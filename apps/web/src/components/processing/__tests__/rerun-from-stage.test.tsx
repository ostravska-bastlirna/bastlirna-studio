import { renderToStaticMarkup } from 'react-dom/server';

import messages from '@/messages/cs.json';

import { type RerunStage, RerunFromStage } from '../rerun-from-stage';

// next-intl ships ESM only; a minimal translator over the real Czech messages.
jest.mock('next-intl', () => ({
  useTranslations: () => (key: string) =>
    String(
      key
        .split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], messages),
    ),
}));

const stages: RerunStage[] = [
  { name: 'transcript', status: 'succeeded' },
  { name: 'ai_editorial', status: 'succeeded' },
  { name: 'highlights', status: 'failed' },
  { name: 'previews', status: 'pending' },
];

describe('RerunFromStage', () => {
  it('starts closed behind a single quiet button', () => {
    const html = renderToStaticMarkup(
      <RerunFromStage stages={stages} pending={false} onRerun={jest.fn()} />,
    );

    expect(html).toContain('Spustit znovu od kroku…');
    expect(html).not.toContain('<select');
  });

  it('offers only finished stages and preselects the failed one', () => {
    const html = renderToStaticMarkup(
      <RerunFromStage stages={stages} pending={false} onRerun={jest.fn()} initiallyOpen />,
    );

    expect(html).toContain('<option value="transcript">[ok] přepis</option>');
    expect(html).toContain('<option value="ai_editorial">[ok] návrhy AI</option>');
    expect(html).toMatch(
      /<option value="highlights" selected="">\[chyba\] pasáže na reels<\/option>/,
    );
    expect(html).not.toContain('value="previews"');
    expect(html).toContain('Spustit znovu od tohoto kroku');
  });

  it('renders nothing when no stage has finished', () => {
    const html = renderToStaticMarkup(
      <RerunFromStage
        stages={[{ name: 'ingest', status: 'pending' }]}
        pending={false}
        onRerun={jest.fn()}
      />,
    );

    expect(html).toBe('');
  });
});
