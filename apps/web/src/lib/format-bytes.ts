/** Shared by server-rendered outputs and client-side uploads. */
const units = ['B', 'kB', 'MB', 'GB', 'TB'];
const number = new Intl.NumberFormat('cs-CZ', { maximumFractionDigits: 1 });

export const formatBytes = (bytes: number) => {
  let value = bytes;
  let unit = 0;

  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }

  return `${number.format(value)} ${units[unit]}`;
};
