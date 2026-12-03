import { diskUsage, readDiskUsage } from '../disk';

test('distinguishes actual used space, available space and filesystem reserves', () => {
  expect(diskUsage({ bsize: 1024, blocks: 100, bfree: 40, bavail: 35 })).toEqual({
    totalBytes: 102400,
    usedBytes: 61440,
    availableBytes: 35840,
    reservedBytes: 5120,
  });
});
test('does not present an invalid zero-capacity filesystem as usable space', () => {
  expect(diskUsage({ bsize: 1024, blocks: 0, bfree: 0, bavail: 0 })).toBeNull();
});
test('reports unavailable capacity when a volume cannot be inspected', async () => {
  expect(await readDiskUsage('/no-such-studio-path/database.sqlite')).toBeNull();
});
