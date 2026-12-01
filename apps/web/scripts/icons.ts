// Renders the PWA and Apple touch icons from the 16×16 pixel mark in src/app/icon.svg.
// The brand manual allows integer scaling with nearest neighbour only, so every icon is
// the mark scaled by a whole factor and centred on the background colour.
// Run with `pnpm --filter @studio/web icons:generate` after changing icon.svg.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

const ROOT = path.resolve(import.meta.dirname, '..');
const SOURCE = path.join(ROOT, 'src/app/icon.svg');
const MARK_SIZE = 16;

type Rect = { x: number; y: number; width: number; height: number; fill: string };
type Icon = { file: string; size: number; scale: number };

// Full-bleed icons use the whole mark (it carries its own background); the maskable
// icon keeps the mark inside the 80 % safe zone, the Apple icon leaves a small margin.
const ICONS: Icon[] = [
  { file: 'public/icons/icon-192.png', size: 192, scale: 12 },
  { file: 'public/icons/icon-512.png', size: 512, scale: 32 },
  { file: 'public/icons/icon-maskable-512.png', size: 512, scale: 16 },
  { file: 'src/app/apple-icon.png', size: 180, scale: 10 },
];

const parseRects = (svg: string): Rect[] =>
  [...svg.matchAll(/<rect ([^>]*)\/>/g)].map(([, attributes = '']) => {
    const read = (name: string, fallback?: string) => {
      const value = new RegExp(`${name}="([^"]+)"`).exec(attributes)?.[1] ?? fallback;

      if (value === undefined) {
        throw new Error(`rect without ${name}`);
      }

      return value;
    };

    return {
      x: Number(read('x', '0')),
      y: Number(read('y', '0')),
      width: Number(read('width')),
      height: Number(read('height')),
      fill: read('fill'),
    };
  });

const rgb = (hex: string): [number, number, number] => {
  const value = Number.parseInt(hex.replace('#', ''), 16);

  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;

  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }

  return c >>> 0;
});

const crc32 = (buffer: Buffer) => {
  let c = 0xffffffff;

  for (const byte of buffer) {
    c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  }

  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  const crc = Buffer.alloc(4);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);

  length.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(body));

  return Buffer.concat([length, body, crc]);
};

const encodePng = (size: number, pixels: Uint8Array) => {
  const header = Buffer.alloc(13);

  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(2, 9); // truecolour RGB

  const rows = Buffer.alloc(size * (size * 3 + 1));

  for (let y = 0; y < size; y += 1) {
    const offset = y * (size * 3 + 1);

    rows[offset] = 0; // filter: none
    rows.set(pixels.subarray(y * size * 3, (y + 1) * size * 3), offset + 1);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

const render = (rects: Rect[], { size, scale }: Icon) => {
  const [background, ...marks] = rects;

  if (!background || background.width !== MARK_SIZE || background.height !== MARK_SIZE) {
    throw new Error('icon.svg must start with a 16×16 background rect');
  }

  const pixels = new Uint8Array(size * size * 3);
  const fill = (x0: number, y0: number, width: number, height: number, colour: string) => {
    const [r, g, b] = rgb(colour);

    for (let y = Math.max(0, y0); y < Math.min(size, y0 + height); y += 1) {
      for (let x = Math.max(0, x0); x < Math.min(size, x0 + width); x += 1) {
        pixels.set([r, g, b], (y * size + x) * 3);
      }
    }
  };
  const origin = (size - MARK_SIZE * scale) / 2;

  if (!Number.isInteger(origin)) {
    throw new Error(`size ${size} cannot centre the mark at scale ${scale}`);
  }

  fill(0, 0, size, size, background.fill);

  for (const rect of marks) {
    fill(
      origin + rect.x * scale,
      origin + rect.y * scale,
      rect.width * scale,
      rect.height * scale,
      rect.fill,
    );
  }

  return encodePng(size, pixels);
};

const rects = parseRects(readFileSync(SOURCE, 'utf8'));

for (const icon of ICONS) {
  const target = path.join(ROOT, icon.file);

  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, render(rects, icon));
  console.info(`${icon.file} ${icon.size}×${icon.size}`);
}
