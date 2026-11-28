import { ulidSchema } from '@studio/contracts';

import { isoNow, newUlid } from '../ids';

describe('newUlid', () => {
  it('produces valid, unique ULIDs ordered by time', () => {
    const ids = Array.from({ length: 500 }, () => newUlid());

    ids.forEach((id) => expect(ulidSchema.safeParse(id).success).toBe(true));
    expect(new Set(ids).size).toBe(ids.length);
    expect(newUlid(1000) < newUlid(2000)).toBe(true);
  });

  it('encodes the timestamp in the first ten characters', () => {
    expect(newUlid(0).slice(0, 10)).toBe('0000000000');
    expect(newUlid(2 ** 48 - 1).slice(0, 10)).toBe('7ZZZZZZZZZ');
  });

  it('rejects timestamps outside the ULID range', () => {
    expect(() => newUlid(-1)).toThrow(RangeError);
    expect(() => newUlid(2 ** 48)).toThrow(RangeError);
  });
});

describe('isoNow', () => {
  it('uses UTC with milliseconds so strings sort by time', () => {
    expect(isoNow(new Date(Date.UTC(2026, 10, 28, 17, 0, 0, 5)))).toBe('2026-11-28T17:00:00.005Z');
  });
});
