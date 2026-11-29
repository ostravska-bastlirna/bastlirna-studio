import 'server-only';

import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The /files proxy adds a signed viewer assertion to every request it forwards to tusd;
 * tusd passes the request headers to its hooks, which accept an upload only with a valid,
 * fresh signature. Browsers cannot forge it: the proxy always overwrites both headers.
 */
export const VIEWER_HEADER = 'x-studio-viewer';
export const SIGNATURE_HEADER = 'x-studio-viewer-signature';

const MAX_AGE_SECONDS = 10 * 60;

const mac = (secret: string, email: string, issuedAt: number) =>
  createHmac('sha256', secret).update(`${email}\n${issuedAt}`).digest('hex');

export const signViewer = (secret: string, email: string, now = Date.now()) => {
  const issuedAt = Math.floor(now / 1000);

  return {
    [VIEWER_HEADER]: email,
    [SIGNATURE_HEADER]: `${issuedAt}.${mac(secret, email, issuedAt)}`,
  };
};

/** Returns the signed email, or null for a missing, forged or stale assertion. */
export const verifyViewer = (
  secret: string,
  email: string | undefined,
  signature: string | undefined,
  now = Date.now(),
): string | null => {
  const match = signature ? /^(\d{1,12})\.([0-9a-f]{64})$/.exec(signature) : null;

  if (!email || !match) {
    return null;
  }

  const issuedAt = Number(match[1]);
  const age = Math.floor(now / 1000) - issuedAt;

  if (age < -30 || age > MAX_AGE_SECONDS) {
    return null;
  }

  const expected = Buffer.from(mac(secret, email, issuedAt), 'hex');
  const actual = Buffer.from(match[2] ?? '', 'hex');

  return timingSafeEqual(expected, actual) ? email : null;
};
