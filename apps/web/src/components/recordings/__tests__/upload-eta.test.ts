import { remainingMs, remainingTime, smoothSpeed } from '../upload-eta';

describe('upload remaining time', () => {
  it('needs a measured speed', () => {
    expect(remainingMs(100, 10, null)).toBeNull();
    expect(remainingMs(100, 10, 0)).toBeNull();
    expect(remainingMs(100, 10, Number.POSITIVE_INFINITY)).toBeNull();
  });

  it('divides the bytes left by the speed', () => {
    expect(remainingMs(1000, 400, 200)).toBe(3000);
    expect(remainingMs(1000, 1200, 200)).toBe(0);
  });

  it('rounds up into seconds, minutes and hours', () => {
    expect(remainingTime(0)).toEqual({ unit: 'seconds', seconds: 5 });
    expect(remainingTime(12_000)).toEqual({ unit: 'seconds', seconds: 15 });
    expect(remainingTime(61_000)).toEqual({ unit: 'minutes', minutes: 2 });
    expect(remainingTime(59 * 60_000)).toEqual({ unit: 'minutes', minutes: 59 });
    expect(remainingTime(125 * 60_000 - 500)).toEqual({ unit: 'hours', hours: 2, minutes: 5 });
  });

  it('moves the averaged speed part way towards a new sample', () => {
    expect(smoothSpeed(null, 100)).toBe(100);
    expect(smoothSpeed(100, 200)).toBeCloseTo(130);
  });
});
