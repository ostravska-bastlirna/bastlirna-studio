import { detectMediaFamily, fileExtension, REQUIRED_ROLES, uploadMetadataSchema } from '..';

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part,
    ),
  );

describe('detectMediaFamily', () => {
  it.each([
    ['mp4', bytes([0, 0, 0, 0x20], 'ftypisom', [0, 0, 0, 0]), 'isobmff'],
    ['mkv', bytes([0x1a, 0x45, 0xdf, 0xa3], [0, 0, 0, 0, 0, 0, 0, 0]), 'matroska'],
    ['wav', bytes('RIFF', [1, 2, 3, 4], 'WAVE'), 'wav'],
    ['rf64', bytes('RF64', [0xff, 0xff, 0xff, 0xff], 'WAVE'), 'wav'],
    ['flac', bytes('fLaC', [0, 0, 0, 0x22, 0, 0, 0, 0]), 'flac'],
    ['mp3 tag', bytes('ID3', [4, 0, 0, 0, 0, 0, 0, 0, 0]), 'mp3'],
    ['mp3 frame', bytes([0xff, 0xfb, 0x90, 0x64], [0, 0, 0, 0, 0, 0, 0, 0]), 'mp3'],
  ])('recognises %s', (_name, head, family) => {
    expect(detectMediaFamily(head)).toBe(family);
  });

  it('rejects other files and too short heads', () => {
    expect(detectMediaFamily(bytes('%PDF-1.7', [0, 0, 0, 0]))).toBeNull();
    expect(detectMediaFamily(bytes('RIFF', [0, 0, 0, 0], 'AVI '))).toBeNull();
    expect(detectMediaFamily(bytes('ftyp'))).toBeNull();
  });
});

describe('upload metadata', () => {
  it('accepts a part and coerces its number', () => {
    expect(
      uploadMetadataSchema.parse({
        recordingId: '01JD4M3K8Q2W5X7Y9Z0ABCDEFG',
        role: 'camera',
        part: '2',
        filename: 'GH020001.MP4',
      }),
    ).toMatchObject({ part: 2, role: 'camera' });
  });

  it.each([
    { part: '0' },
    { part: '100' },
    { role: 'slides' },
    { recordingId: '../../etc' },
    { filename: '' },
  ])('rejects %o', (override) => {
    expect(
      uploadMetadataSchema.safeParse({
        recordingId: '01JD4M3K8Q2W5X7Y9Z0ABCDEFG',
        role: 'camera',
        part: '1',
        filename: 'a.mp4',
        ...override,
      }).success,
    ).toBe(false);
  });

  it('extracts only plain lowercase extensions', () => {
    expect(fileExtension('GH010001.MP4')).toBe('mp4');
    expect(fileExtension('talk.final.wav ')).toBe('wav');
    expect(fileExtension('noextension')).toBeNull();
    expect(fileExtension('evil.mp4/../x')).toBeNull();
  });

  it('requires every profile to have at least one role', () => {
    expect(Object.values(REQUIRED_ROLES).every((roles) => roles.length > 0)).toBe(true);
  });
});
