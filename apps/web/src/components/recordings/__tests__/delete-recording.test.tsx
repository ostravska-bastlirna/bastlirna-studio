import { renderToStaticMarkup } from 'react-dom/server';
import messages from '@/messages/cs.json';
import { DeleteRecording } from '../delete-recording';

jest.mock('next-intl', () => ({
  useTranslations: () => (key: string) =>
    key
      .split('.')
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], messages),
}));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }),
}));
jest.mock('@/app/recordings/[id]/actions', () => ({ deleteAction: jest.fn() }));
jest.mock('../upload-store', () => ({ stopRecordingUploads: jest.fn() }));

it('requires confirmation naming the recording and explains deletion of unfinished jobs and files', () => {
  const html = renderToStaticMarkup(<DeleteRecording recordingId="REC" title="Moje přednáška" />);
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain('<dialog');
  expect(html).toContain('Moje přednáška');
  expect(html).toContain('nedokončených');
  expect(html).toContain('soubory');
  expect(html.indexOf('Nechat nahrávku')).toBeLessThan(html.indexOf('Trvale smazat'));
});
