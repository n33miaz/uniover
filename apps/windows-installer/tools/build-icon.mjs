// Builds apps/windows-installer/uniover.ico, the icon of uniover.exe, from the app artwork (apps/web/public/favicon.svg) with
// the sharp of the web app. The .ico is versioned: the installer build does not need Node, and running this script again
// without touching the artwork changes nothing.
// Usage: node apps/windows-installer/tools/build-icon.mjs
// UNIOVER_SHARP_FROM: path of another package.json to resolve sharp from, when apps/web has no node_modules.
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(process.env.UNIOVER_SHARP_FROM ?? new URL('../../web/package.json', import.meta.url));
const sharp = require('sharp');

const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
// Stroke of the waves, in units of the 512 artwork (48 as drawn). At the smallest sizes 48 is 1.5 to 2.25 px and washes out.
const STROKES = new Map([
  [16, 58],
  [20, 54],
  [24, 52],
]);

const artwork = await readFile(new URL('../../web/public/favicon.svg', import.meta.url), 'utf8');

async function render(size) {
  const svg = artwork
    .replace('width="512" height="512"', `width="${size}" height="${size}"`)
    .replace('stroke-width="48"', `stroke-width="${STROKES.get(size) ?? 48}"`);
  const { data, info } = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width !== size || info.height !== size || info.channels !== 4) {
    throw new Error(`the ${size} px frame came out as ${info.width}x${info.height}, ${info.channels} channels`);
  }
  return data;
}

// An uncompressed 32-bit icon frame: header with twice the height, BGRA rows bottom-up, then the 1-bit transparency mask.
function bitmap(rgba, size) {
  const maskStride = Math.ceil(size / 32) * 4;
  const out = Buffer.alloc(40 + size * size * 4 + maskStride * size);
  out.writeUInt32LE(40, 0);
  out.writeInt32LE(size, 4);
  out.writeInt32LE(size * 2, 8);
  out.writeUInt16LE(1, 12);
  out.writeUInt16LE(32, 14);
  out.writeUInt32LE(out.length - 40, 20);
  for (let y = 0; y < size; y++) {
    const row = size - 1 - y;
    for (let x = 0; x < size; x++) {
      const from = (y * size + x) * 4;
      const to = 40 + (row * size + x) * 4;
      out[to] = rgba[from + 2];
      out[to + 1] = rgba[from + 1];
      out[to + 2] = rgba[from];
      out[to + 3] = rgba[from + 3];
      if (rgba[from + 3] === 0) out[40 + size * size * 4 + row * maskStride + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

const frames = [];
for (const size of SIZES) {
  const rgba = await render(size);
  // Only 256 is a PNG: old shell dialogs and Icon.ToBitmap draw small PNG frames badly.
  frames.push(
    size === 256
      ? await sharp(rgba, { raw: { width: size, height: size, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer()
      : bitmap(rgba, size),
  );
}

const header = Buffer.alloc(6 + 16 * frames.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(frames.length, 4);
let offset = header.length;
frames.forEach((frame, index) => {
  const at = 6 + 16 * index;
  header.writeUInt8(SIZES[index] % 256, at);
  header.writeUInt8(SIZES[index] % 256, at + 1);
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(frame.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += frame.length;
});

const target = fileURLToPath(new URL('../uniover.ico', import.meta.url));
const ico = Buffer.concat([header, ...frames]);
await writeFile(target, ico);
console.log(`[icon] uniover.ico ${ico.length} bytes, frames ${SIZES.join(', ')}`);
