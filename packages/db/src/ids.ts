import { randomBytes } from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

// ULID: 48-bit millisecond timestamp + 80 random bits, Crockford base32.
export const newUlid = (now: number = Date.now()): string => {
  if (!Number.isSafeInteger(now) || now < 0 || now >= 2 ** 48) {
    throw new RangeError('Timestamp out of ULID range');
  }

  let time = '';
  let remaining = now;

  for (let i = 0; i < 10; i += 1) {
    time = CROCKFORD[remaining % 32] + time;
    remaining = Math.floor(remaining / 32);
  }

  const random = randomBytes(16);
  let entropy = '';

  for (let i = 0; i < 16; i += 1) {
    entropy += CROCKFORD[(random[i] ?? 0) % 32];
  }

  return time + entropy;
};

// Canonical stored time format: UTC with milliseconds, sortable as a string.
export const isoNow = (now: Date = new Date()): string => now.toISOString();
