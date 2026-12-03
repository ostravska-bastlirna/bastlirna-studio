import { renderToStaticMarkup } from 'react-dom/server';

import messages from '@/messages/cs.json';

import { RecordingActions } from '../recording-actions';

jest.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => (key: string) =>
    String(
      (namespace ? `${namespace}.${key}` : key)
        .split('.')
        .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], messages),
    ),
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/app/recordings/[id]/actions', () => ({}));

const render = (errorCode: string) =>
  renderToStaticMarkup(
    <RecordingActions
      recordingId="REC"
      status="FAILED"
      stages={[
        { name: 'reels', status: 'succeeded', errorCode: null },
        { name: 'check', status: 'failed', errorCode },
      ]}
    />,
  );

test('offers explicit acceptance of legacy quality findings', () => {
  expect(render('check_failed')).toContain('Přijmout nález a dokončit');
  expect(render('check_failed')).toContain('hotová videa se znovu nerenderují');
});

test('does not offer to bypass execution errors', () => {
  expect(render('command_failed')).not.toContain('Přijmout nález a dokončit');
});
