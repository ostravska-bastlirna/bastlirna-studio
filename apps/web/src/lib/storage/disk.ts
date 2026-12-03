import 'server-only';

import type { StatsFs } from 'node:fs';
import { statfs } from 'node:fs/promises';

type FileSystemSpace = Pick<StatsFs, 'bsize' | 'blocks' | 'bfree' | 'bavail'>;

export const diskUsage = (space: FileSystemSpace) => {
  const totalBytes = space.bsize * space.blocks;
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    return null;
  }

  const free = Math.min(space.blocks, Math.max(0, space.bfree));
  const available = Math.min(free, Math.max(0, space.bavail));
  return {
    totalBytes,
    usedBytes: (space.blocks - free) * space.bsize,
    availableBytes: available * space.bsize,
    reservedBytes: (free - available) * space.bsize,
  };
};

/** This volume's capacity, not an assumed S3 quota. No recursive filesystem scans. */
export const readDiskUsage = async (path: string) => {
  try {
    return diskUsage(await statfs(path));
  } catch {
    return null;
  }
};
export type DiskUsage = ReturnType<typeof diskUsage>;
