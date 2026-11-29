import 'server-only';

import { openDatabase, type StudioDatabase } from '@studio/db';

import { env } from '@/env';

let reader: StudioDatabase | null = null;

/** Shared read-only connection; SQLite WAL lets it read while the worker writes. */
export const readDatabase = (): StudioDatabase => {
  reader ??= openDatabase(env.DATABASE_PATH, { readonly: true });

  return reader;
};
