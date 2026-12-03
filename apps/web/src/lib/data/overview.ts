import 'server-only';

import { getStudioOverview } from '@studio/db';

import { env } from '@/env';
import { readDiskUsage } from '@/lib/storage/disk';

import { readDatabase } from './database';

export const loadOverview = async () => ({
  ...getStudioOverview(readDatabase()),
  disk: await readDiskUsage(env.DATABASE_PATH),
});
