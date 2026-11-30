import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';

import { config } from '@/proxy';

import { uploadPath } from '../tus-proxy';

jest.mock('@/lib/auth/access', () => ({}));

describe('uploadPath', () => {
  it('passes tus upload IDs through', () => {
    expect(uploadPath([])).toBe('');
    expect(
      uploadPath([
        'recordings',
        '01JD4M3K8Q2W5X7Y9Z0ABCDEFG',
        'originals',
        'camera',
        'part-01-x.mp4+abc.def',
      ]),
    ).toBe('recordings/01JD4M3K8Q2W5X7Y9Z0ABCDEFG/originals/camera/part-01-x.mp4+abc.def');
  });

  it.each([[['..', 'etc']], [['a', '.']], [['a b']], [['a?b']], [['a#b']]])(
    'refuses %j',
    (segments) => {
      expect(uploadPath(segments)).toBeNull();
    },
  );
});

describe('proxy matcher', () => {
  const matches = (url: string) =>
    unstable_doesMiddlewareMatch({ config, url: `http://localhost${url}` });

  it('skips the streaming upload proxy and the tusd hooks', () => {
    expect(matches('/files')).toBe(false);
    expect(matches('/files/recordings/x')).toBe(false);
    expect(matches('/api/uploads/hooks')).toBe(false);
    expect(matches('/api/health')).toBe(false);
  });

  it('still guards everything else', () => {
    expect(matches('/')).toBe(true);
    expect(matches('/recordings/new')).toBe(true);
    expect(matches('/filesystem')).toBe(true);
    expect(matches('/api/uploads/hooks/x')).toBe(true);
    expect(matches('/api/recordings/x/stream')).toBe(true);
  });
});
