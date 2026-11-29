import { SIGNATURE_HEADER, signViewer, VIEWER_HEADER, verifyViewer } from '../signature';

const SECRET = 's'.repeat(32);
const NOW = Date.UTC(2026, 10, 29, 12);

describe('viewer signature', () => {
  const signed = signViewer(SECRET, 'org@example.test', NOW);

  it('accepts a fresh signature', () => {
    expect(
      verifyViewer(SECRET, signed[VIEWER_HEADER], signed[SIGNATURE_HEADER], NOW + 60_000),
    ).toBe('org@example.test');
  });

  it.each([
    ['another email', 'other@example.test', signed[SIGNATURE_HEADER], NOW],
    [
      'another secret',
      signed[VIEWER_HEADER],
      signViewer('x'.repeat(32), 'org@example.test', NOW)[SIGNATURE_HEADER],
      NOW,
    ],
    ['a stale signature', signed[VIEWER_HEADER], signed[SIGNATURE_HEADER], NOW + 11 * 60_000],
    ['a future signature', signed[VIEWER_HEADER], signed[SIGNATURE_HEADER], NOW - 5 * 60_000],
    ['garbage', signed[VIEWER_HEADER], 'abc', NOW],
    ['no signature', signed[VIEWER_HEADER], undefined, NOW],
  ])('rejects %s', (_name, email, signature, now) => {
    expect(verifyViewer(SECRET, email, signature, now)).toBeNull();
  });
});
