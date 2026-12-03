import { renderToStaticMarkup } from 'react-dom/server';

import messages from '@/messages/cs.json';

import { StatusBarView } from '../status-bar';
import { TabBar } from '../tab-bar';

let mockPathname = '/';

// next-intl ships ESM only; a minimal translator over the real Czech messages,
// with the one plural rule the bar uses.
jest.mock('next-intl', () => ({
  useTranslations:
    (namespace: string) => (key: string, values?: Record<string, string | number>) => {
      const template = String(
        `${namespace}.${key}`
          .split('.')
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], messages),
      );

      if (values && 'count' in values) {
        return `${values.count} nahrávky`;
      }

      return Object.entries(values ?? {}).reduce(
        (text, [name, value]) => text.replace(`{${name}}`, String(value)),
        template,
      );
    },
}));
jest.mock('next/navigation', () => ({ usePathname: () => mockPathname }));

const item = (id: string, stage: 'transcript' | 'highlights' | null = null) => ({
  id,
  title: `talk ${id}`,
  stage,
});

describe('StatusBarView', () => {
  it('says nothing runs when the summary is empty', () => {
    const html = renderToStaticMarkup(
      <StatusBarView
        state={{ status: 'ready', summary: { tone: 'idle', segments: [], worker: null } }}
      />,
    );

    expect(html).toContain('[ok] nic neběží ani nečeká');
    expect(html).toContain('env(safe-area-inset-top)');
  });

  it('links a single failed recording and names its failed stage', () => {
    const html = renderToStaticMarkup(
      <StatusBarView
        state={{
          status: 'ready',
          summary: {
            tone: 'error',
            segments: [{ kind: 'failed', items: [item('01A', 'highlights')] }],
            worker: null,
          },
        }}
      />,
    );

    expect(html).toContain('[chyba]');
    expect(html).toContain('href="/recordings/01A"');
    expect(html).toContain('(pasáže na reels)');
  });

  it('links several recordings to the overview and explains the wait', () => {
    const html = renderToStaticMarkup(
      <StatusBarView
        state={{
          status: 'ready',
          summary: {
            tone: 'active',
            segments: [{ kind: 'waiting', items: [item('01A'), item('01B')] }],
            worker: { state: 'paused', reasons: ['scheduler_busy'] },
          },
        }}
      />,
    );

    expect(html).toContain('[ček]');
    expect(html).toContain('href="/"');
    expect(html).toContain('2 nahrávky');
    expect(html).toContain('server: běží jiná náročná úloha');
  });

  it('colours the whole bar by the most serious state', () => {
    const bar = (tone: 'idle' | 'active' | 'error' | 'critical') =>
      renderToStaticMarkup(
        <StatusBarView
          state={{
            status: 'ready',
            summary: {
              tone,
              segments: tone === 'idle' ? [] : [{ kind: 'failed', items: [item('01A')] }],
              worker: null,
            },
          }}
        />,
      );

    expect(bar('idle')).toContain('bg-surface');
    expect(bar('active')).toContain('bg-azure');
    expect(bar('error')).toContain('bg-amber');
    expect(bar('critical')).toContain('bg-alarm');
    expect(bar('critical')).toContain('data-tone="critical"');
    // The tag still says what happened, not only the colour.
    expect(bar('critical')).toContain('[chyba]');
  });

  it('keeps past failures in a collapsed history without colouring the active bar', () => {
    const html = renderToStaticMarkup(
      <StatusBarView
        state={{
          status: 'ready',
          summary: {
            tone: 'active',
            segments: [{ kind: 'running', items: [item('current')] }],
            worker: null,
            history: [item('old', 'highlights')],
          },
        }}
      />,
    );
    expect(html).toContain('data-tone="active"');
    expect(html).toContain('<details');
    expect(html).not.toContain('<details open');
    expect(html).toContain('href="/recordings/old"');
    expect(html).toContain('historie problémů');
  });

  it('shows a loading line before the first answer', () => {
    expect(renderToStaticMarkup(<StatusBarView state={{ status: 'loading' }} />)).toContain(
      '[..] načítám stav…',
    );
  });
});

describe('TabBar', () => {
  it('puts a label next to every icon and marks the current page', () => {
    mockPathname = '/recordings/new';
    const html = renderToStaticMarkup(<TabBar />);

    for (const label of ['přehled', 'galerie', 'nová nahrávka', 'jak to funguje']) {
      expect(html).toContain(label);
    }

    expect(html.match(/<svg/g)).toHaveLength(4);
    expect(html).toMatch(/<a aria-current="page"[^>]*href="\/recordings\/new"/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });
});
