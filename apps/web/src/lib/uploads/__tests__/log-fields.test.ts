import { uploadClientEventSchema } from '../client-events';
import { countBytes, uploadPathFields } from '../log-fields';

jest.mock('@/lib/log', () => ({}));

describe('uploadPathFields', () => {
  it('keeps recording, role and part but not the file name', () => {
    const fields = uploadPathFields(
      'recordings/01JD4M3K8Q2W5X7Y9Z0ABCDEFG/originals/video/part-01-moje-prednaska.mp4+abc',
    );

    expect(fields).toEqual({ recording_id: '01JD4M3K8Q2W5X7Y9Z0ABCDEFG', role: 'video', part: 1 });
    expect(JSON.stringify(fields)).not.toContain('prednaska');
  });

  it('returns nothing for the creation endpoint or foreign paths', () => {
    expect(uploadPathFields('')).toEqual({});
    expect(uploadPathFields('other/x')).toEqual({});
  });
});

describe('countBytes', () => {
  it('counts streamed bytes without changing them', async () => {
    const source = new ReadableStream<Uint8Array>({
      start: (controller) => {
        controller.enqueue(new Uint8Array(3));
        controller.enqueue(new Uint8Array(5));
        controller.close();
      },
    });
    const counted = countBytes(source);
    const body = await new Response(counted.stream).arrayBuffer();

    expect(body.byteLength).toBe(8);
    expect(counted.received()).toBe(8);
  });
});

describe('uploadClientEventSchema', () => {
  const valid = {
    event: 'retrying',
    recordingId: '01JD4M3K8Q2W5X7Y9Z0ABCDEFG',
    role: 'video',
    part: 1,
    sizeBytes: 1_700_000_000,
    sentBytes: 204_000_000,
    attempt: 2,
    delayMs: 1000,
    status: 0,
    code: 'network',
  };

  it('accepts what the browser reports', () => {
    expect(uploadClientEventSchema.safeParse(valid).success).toBe(true);
  });

  it('refuses anything that could carry the file name or free text', () => {
    expect(uploadClientEventSchema.safeParse({ ...valid, fileName: 'x.mp4' }).success).toBe(false);
    expect(uploadClientEventSchema.safeParse({ ...valid, code: 'Some text' }).success).toBe(false);
    expect(uploadClientEventSchema.safeParse({ ...valid, event: 'anything' }).success).toBe(false);
  });
});
