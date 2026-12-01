import { renderToStaticMarkup } from 'react-dom/server';

import messages from '@/messages/cs.json';

import { ConfirmRemove, type Row } from '../upload-board';

// next-intl ships ESM only; a minimal namespaced translator over the real Czech messages.
jest.mock('next-intl', () => ({
  useTranslations:
    (namespace = '') =>
    (key: string, values: Record<string, unknown> = {}) => {
      const text = [namespace, key]
        .filter(Boolean)
        .join('.')
        .split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], messages);

      return String(text).replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
    },
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/app/recordings/[id]/upload/actions', () => ({}));
jest.mock('tus-js-client', () => ({ Upload: jest.fn() }));

const row = (state: Row['state'], sent: number): Row => ({
  key: 'video-1',
  role: 'video',
  part: 1,
  fileName: 'x.mp4',
  size: 1_700_000_000,
  state,
  sent,
  speed: null,
  reason: null,
  local: null,
  note: null,
  serverId: 'u1',
});

describe('ConfirmRemove', () => {
  it('asks before deleting what was uploaded, with cancel first', () => {
    const html = renderToStaticMarkup(
      <ConfirmRemove row={row('uploading', 958_000_000)} onConfirm={jest.fn()} />,
    );

    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('Odebrat část 1?');
    expect(html).toContain('Už nahraných 958 MB se ze serveru smaže a nejde to vrátit.');
    expect(html).toContain('Probíhající nahrávání se zastaví.');
    expect(html.indexOf('Nechat')).toBeLessThan(html.lastIndexOf('Odebrat<'));
  });

  it('keeps the message short for a part with nothing uploaded', () => {
    const html = renderToStaticMarkup(
      <ConfirmRemove row={row('failed', 0)} onConfirm={jest.fn()} />,
    );

    expect(html).toContain('Část zmizí ze seznamu.');
    expect(html).not.toContain('Probíhající');
  });
});
