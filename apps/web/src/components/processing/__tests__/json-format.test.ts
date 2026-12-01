import { JSON_PREVIEW_LIMIT, formatJson, isJsonPreviewable } from '../json-format';

describe('formatJson', () => {
  it('pretty-prints valid JSON with two spaces', () => {
    expect(formatJson('{"version":1,"chapters":[]}')).toBe(
      '{\n  "version": 1,\n  "chapters": []\n}',
    );
  });

  it('returns text that does not parse unchanged', () => {
    expect(formatJson('not json {')).toBe('not json {');
  });
});

describe('isJsonPreviewable', () => {
  const base = { contentType: 'application/json', fileName: 'ai.json', sizeBytes: 1400 };

  it('accepts small JSON outputs', () => {
    expect(isJsonPreviewable(base)).toBe(true);
    expect(isJsonPreviewable({ ...base, contentType: 'application/octet-stream' })).toBe(true);
  });

  it('rejects other files and oversized JSON', () => {
    expect(isJsonPreviewable({ ...base, contentType: 'text/vtt', fileName: 'subs.vtt' })).toBe(
      false,
    );
    expect(isJsonPreviewable({ ...base, sizeBytes: JSON_PREVIEW_LIMIT + 1 })).toBe(false);
  });
});
