import { z } from 'zod';

// ULID: 26 Crockford base32 characters. Safe as a storage path segment and sortable by time.
export const ULID_PATTERN = '[0-9A-HJKMNP-TV-Z]{26}';

export const ulidSchema = z.string().regex(new RegExp(`^${ULID_PATTERN}$`), 'Expected a ULID');

export const isoDateTimeSchema = z.iso.datetime({ offset: true });

// Seconds on the main audio time axis.
export const secondsSchema = z.number().finite().nonnegative();

export const sha256Schema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, 'Expected a lowercase SHA-256 hex digest');

export type Ulid = z.infer<typeof ulidSchema>;
