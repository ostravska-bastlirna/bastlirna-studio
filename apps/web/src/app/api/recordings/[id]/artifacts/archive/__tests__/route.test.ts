import type { ArtifactView } from '@studio/db';

const mockOutputs: ArtifactView[] = [];
const fetchObject = jest.fn();

jest.mock('@/lib/auth/access', () => ({
  ACCESS_HEADER: 'cf-access-jwt-assertion',
  AccessDeniedError: class extends Error {},
  verifyAccess: jest.fn(async () => ({ email: 'org@example.test' })),
}));
jest.mock('@/lib/data/database', () => ({ readDatabase: () => ({}) }));
jest.mock('@studio/db', () => ({ listOutputs: () => mockOutputs }));
jest.mock('@/lib/storage/objects', () => ({ fetchObject }));

import { archiveEntryName, GET } from '../route';

const RECORDING = '01M8VK180BNFVDYQQD0QJH8PK6';
const output = (id: string, kind: string, path: string, body: string): ArtifactView => ({
  id,
  kind,
  objectKey: `recordings/${RECORDING}/${path}`,
  fileName: path.split('/').at(-1) ?? path,
  sizeBytes: new TextEncoder().encode(body).length,
  contentType: 'application/json',
  createdAt: '2026-12-02T10:00:00.000Z',
});

const call = () =>
  GET(new Request(`http://studio.test/api/recordings/${RECORDING}/artifacts/archive`), {
    params: Promise.resolve({ id: RECORDING }),
  });

/** File names from the ZIP central directory. */
const entryNames = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const names: string[] = [];

  for (let at = 0; at + 46 <= bytes.length; at += 1) {
    if (view.getUint32(at, true) === 0x02014b50) {
      const length = view.getUint16(at + 28, true);
      names.push(new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + length)));
    }
  }

  return names;
};

describe('GET /api/recordings/[id]/artifacts/archive', () => {
  beforeEach(() => {
    mockOutputs.length = 0;
    fetchObject.mockReset();
  });

  it('strips the recording prefix so outputs and previews keep distinct paths', () => {
    expect(archiveEntryName(RECORDING, `recordings/${RECORDING}/outputs/reels/r1.mp4`)).toBe(
      'outputs/reels/r1.mp4',
    );
  });

  it('returns 404 when there is nothing to pack', async () => {
    expect((await call()).status).toBe(404);
  });

  it('streams every output into one ZIP with an exact length', async () => {
    mockOutputs.push(
      output('a', 'chapters', 'outputs/metadata/chapters.json', '{"chapters":[]}'),
      output('b', 'preview', 'previews/reels/r1.json', '{"x":1}'),
    );
    fetchObject.mockImplementation(async (key: string) => {
      const item = mockOutputs.find((candidate) => candidate.objectKey === key);

      return new Response(item?.id === 'a' ? '{"chapters":[]}' : '{"x":1}');
    });

    const response = await call();
    const bytes = new Uint8Array(await response.arrayBuffer());

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/zip');
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="vystupy-${RECORDING}.zip"`,
    );
    expect(Number(response.headers.get('content-length'))).toBe(bytes.length);
    expect(entryNames(bytes)).toEqual(['outputs/metadata/chapters.json', 'previews/reels/r1.json']);
  });
});

test('gallery archives exclude working previews', async () => {
  mockOutputs.length = 0;
  mockOutputs.push(
    output('a', 'metadata', 'outputs/metadata/chapters.json', '{}'),
    output('b', 'preview', 'previews/reels/r1.json', '{}'),
  );
  fetchObject.mockImplementation(async () => new Response('{}'));
  const response = await GET(
    new Request(`http://studio.test/api/recordings/${RECORDING}/artifacts/archive?final=1`),
    { params: Promise.resolve({ id: RECORDING }) },
  );
  expect(entryNames(new Uint8Array(await response.arrayBuffer()))).toEqual([
    'outputs/metadata/chapters.json',
  ]);
});
