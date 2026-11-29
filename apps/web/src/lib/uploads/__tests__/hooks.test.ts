/* eslint-disable @typescript-eslint/no-non-null-assertion -- test fixtures exist by construction */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createRecording,
  listUploads,
  migrate,
  openDatabase,
  type StudioDatabase,
} from '@studio/db';

import { handleHook, type HookDependencies, type HookRequest } from '../hooks';
import { signViewer } from '../signature';

const SECRET = 'h'.repeat(32);
const MP4_HEAD = Uint8Array.from([0, 0, 0, 0x20, ...Buffer.from('ftypisom'), 0, 0, 0, 0]);
const PDF_HEAD = Uint8Array.from(Buffer.from('%PDF-1.7 hello world'));

const input = {
  eventName: 'Bastlírna #2',
  eventDate: '2026-12-16',
  talkTitle: 'Meteostanice',
  speakerName: 'Jana Nováková',
  language: 'cs',
  vocabulary: [],
  consentConfirmed: true,
  profile: 'camera_mic',
  mode: 'review',
  outputs: ['lecture_video'],
};

describe('tusd hooks', () => {
  let dir: string;
  let db: StudioDatabase;
  let recordingId: string;
  let stored: Map<string, { size: number; head: Uint8Array }>;
  let deps: HookDependencies;

  const headers = (email = 'org@example.test', secret = SECRET) =>
    Object.fromEntries(
      Object.entries(signViewer(secret, email)).map(([name, value]) => [
        name.replace(/(^|-)([a-z])/g, (m) => m.toUpperCase()),
        [value],
      ]),
    );

  const hook = (Type: string, upload: HookRequest['Event']['Upload'], header = headers()) =>
    handleHook(
      { Type, Event: { Upload: upload, HTTPRequest: { Method: 'POST', Header: header } } },
      deps,
    );

  const create = (MetaData: Record<string, string>, Size = 1000) =>
    hook('pre-create', { ID: null, Size, MetaData });

  const camera = { recordingId: '', role: 'camera', part: '1', filename: 'GH010001.MP4' };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'studio-web-'));
    db = openDatabase(join(dir, 'studio.sqlite'));
    migrate(db);
    recordingId = createRecording(db, { input, createdBy: 'org@example.test' }).id;
    camera.recordingId = recordingId;
    stored = new Map();
    deps = {
      db,
      secret: SECRET,
      maxUploadBytes: 10_000,
      readHead: async (key) => stored.get(key)!.head,
      statObject: async (key) => stored.get(key)?.size ?? null,
    };
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('assigns an ID-based storage key on creation', async () => {
    const response = await create(camera);

    expect(response.RejectUpload).toBeUndefined();
    expect(response.ChangeFileInfo?.ID).toMatch(
      new RegExp(`^recordings/${recordingId}/originals/camera/part-01-[0-9a-z]{26}\\.mp4$`),
    );
  });

  it.each([
    ['no signature', {}],
    ['a forged signature', headers('org@example.test', 'x'.repeat(32))],
  ])('rejects creation with %s', async (_name, header) => {
    const response = await hook('pre-create', { Size: 1000, MetaData: camera }, header);

    expect(response).toMatchObject({ RejectUpload: true, HTTPResponse: { StatusCode: 401 } });
    expect(listUploads(db, recordingId)).toEqual([]);
  });

  it.each([
    ['invalid metadata', { part: 'x' }, 1000, 400],
    ['an unknown recording', { recordingId: '01JD4M3K8Q2W5X7Y9Z0ABCDEFG' }, 1000, 404],
    ['a role the profile does not use', { role: 'screen' }, 1000, 400],
    ['a wrong extension', { filename: 'notes.pdf' }, 1000, 415],
    ['an oversized file', {}, 10_001, 413],
  ])('rejects %s', async (_name, override, size, status) => {
    expect(await create({ ...camera, ...override }, size)).toMatchObject({
      RejectUpload: true,
      HTTPResponse: { StatusCode: status },
    });
  });

  it('rejects deferred lengths', async () => {
    expect(
      await hook('pre-create', { SizeIsDeferred: true, Size: null, MetaData: camera }),
    ).toMatchObject({ RejectUpload: true });
  });

  it('accepts a finished part only when its content matches the role', async () => {
    const good = (await create(camera)).ChangeFileInfo!.ID;
    const bad = (await create({ ...camera, part: '2', filename: 'x.mp4' })).ChangeFileInfo!.ID;

    stored.set(good, { size: 1000, head: MP4_HEAD });
    stored.set(bad, { size: 1000, head: PDF_HEAD });
    await hook('post-finish', { ID: `${good}+multipart`, Size: 1000, Storage: { Key: good } });
    await hook('post-finish', { ID: `${bad}+multipart`, Size: 1000, Storage: { Key: bad } });

    expect(listUploads(db, recordingId)).toEqual([
      expect.objectContaining({ part: 1, status: 'uploaded' }),
      expect.objectContaining({ part: 2, status: 'rejected', statusReason: 'unrecognized_format' }),
    ]);
  });

  it('leaves the part unfinished when storage cannot be read', async () => {
    const key = (await create(camera)).ChangeFileInfo!.ID;

    deps.statObject = async () => {
      throw new Error('down');
    };
    await hook('post-finish', { ID: key, Size: 1000, Storage: { Key: key } });

    expect(listUploads(db, recordingId)[0]?.status).toBe('uploading');
  });

  it('removes a part on termination until the recording is submitted', async () => {
    const key = (await create(camera)).ChangeFileInfo!.ID;

    expect(await hook('pre-terminate', { ID: key, Storage: { Key: key } })).toEqual({});
    expect(listUploads(db, recordingId)).toEqual([]);

    db.prepare(`UPDATE recordings SET status = 'QUEUED' WHERE id = ?`).run(recordingId);
    const other = 'recordings/' + recordingId + '/originals/camera/part-09-x.mp4';

    expect(await hook('pre-terminate', { ID: other, Storage: { Key: other } })).toMatchObject({
      RejectTermination: true,
    });
  });

  it('ignores keys outside the originals of a recording', async () => {
    expect(
      await hook('post-finish', {
        ID: '../../etc/passwd',
        Size: 1,
        Storage: { Key: '../../etc/passwd' },
      }),
    ).toEqual({});
  });
});
