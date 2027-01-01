import { ScreenFrameLimits } from './screen-frame';

// Local copies of non-exported constants from screen-frame.ts
export const HEADER_BYTES = 16;
export const MAGIC = 0x554f5346; // "UOSF"
export const VERSION = 1;
export const BLOCKS_VERSION = 2;
export const MAX_PARTS = 255;
export const MAX_JPEG_BYTES = 8 * 1024 ** 2;
export const CHUNK_BYTES = 16 * 1024;
export const MAX_CHUNKS = Math.ceil((HEADER_BYTES + MAX_JPEG_BYTES) / CHUNK_BYTES);
export const MAX_SIDE = 16_384;
export const PARTS_HEADER_BYTES = 4;
export const PART_HEADER_BYTES = 12;

/** Creates a minimal valid JPEG buffer with SOF marker containing the given dimensions. */
export function createJpeg(width: number, height: number): Uint8Array {
  // JPEG header: SOI (0xFFD8) + SOF0 (0xFFC0) + length (2) + precision (1) + height (2) + width (2) + components (1) + 3*components
  const components = 3; // Y, Cb, Cr
  const sofLength = 8 + 3 * components; // 17 bytes
  const buffer = new Uint8Array([
    0xff,
    0xd8, // SOI
    0xff,
    0xc0, // SOF0
    (sofLength >> 8) & 0xff,
    sofLength & 0xff, // length
    8, // precision
    (height >> 8) & 0xff,
    height & 0xff, // height
    (width >> 8) & 0xff,
    width & 0xff, // width
    components,
    // Component 1: Y
    1,
    0x11,
    0,
    // Component 2: Cb
    2,
    0x11,
    1,
    // Component 3: Cr
    3,
    0x11,
    1,
  ]);
  return buffer;
}

/** Creates a JPEG padded to a specific size (for multi-chunk testing). */
export function createPaddedJpeg(width: number, height: number, targetSize: number): Uint8Array {
  const jpeg = createJpeg(width, height);
  if (jpeg.length >= targetSize) return jpeg;
  const padded = new Uint8Array(targetSize);
  padded.set(jpeg);
  // Fill rest with 0xFF (valid JPEG padding)
  for (let i = jpeg.length; i < targetSize; i++) {
    padded[i] = 0xff;
  }
  return padded;
}

/** Creates a frame: first message has header + first chunk, subsequent messages have remaining chunks. */
export function createFrameChunks(
  sequence: number,
  width: number,
  height: number,
  jpeg: Uint8Array,
  version: number = VERSION,
): ArrayBuffer[] {
  const header = new ArrayBuffer(HEADER_BYTES);
  const view = new DataView(header);
  view.setUint32(0, MAGIC, false);
  view.setUint8(4, version);
  view.setUint16(6, width, false);
  view.setUint16(8, height, false);
  view.setUint16(10, sequence, false);
  view.setUint32(12, jpeg.length, false);
  // reserved bytes at 14,15 are 0

  const chunks: ArrayBuffer[] = [];
  // First message: header + first chunk of JPEG (up to CHUNK_BYTES)
  const firstChunkSize = Math.min(jpeg.length, CHUNK_BYTES);
  const firstMessage = new Uint8Array(HEADER_BYTES + firstChunkSize);
  firstMessage.set(new Uint8Array(header), 0);
  firstMessage.set(jpeg.slice(0, firstChunkSize), HEADER_BYTES);
  chunks.push(firstMessage.buffer);

  // Remaining chunks
  for (let offset = firstChunkSize; offset < jpeg.length; offset += CHUNK_BYTES) {
    const slice = jpeg.slice(offset, offset + CHUNK_BYTES);
    chunks.push(slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength));
  }
  return chunks;
}

/** Creates a frame with parts (blocks version) for testing. */
export function createBlocksFrameChunks(
  sequence: number,
  width: number,
  height: number,
  base: number,
  parts: readonly { x: number; y: number; width: number; height: number; jpeg: Uint8Array }[],
): ArrayBuffer[] {
  // Build parts body
  const count = parts.length;
  let bodySize = PARTS_HEADER_BYTES + count * PART_HEADER_BYTES;
  for (const part of parts) {
    bodySize += part.jpeg.length;
  }

  const header = new ArrayBuffer(HEADER_BYTES);
  const view = new DataView(header);
  view.setUint32(0, MAGIC, false);
  view.setUint8(4, BLOCKS_VERSION);
  view.setUint16(6, width, false);
  view.setUint16(8, height, false);
  view.setUint16(10, sequence, false);
  view.setUint32(12, bodySize, false);

  const body = new Uint8Array(bodySize);
  let offset = 0;
  const bodyView = new DataView(body.buffer);
  bodyView.setUint16(offset, base, false);
  offset += 2;
  bodyView.setUint16(offset, count, false);
  offset += 2;

  // Write part headers
  for (const part of parts) {
    bodyView.setUint16(offset, part.x, false);
    bodyView.setUint16(offset + 2, part.y, false);
    bodyView.setUint16(offset + 4, part.width, false);
    bodyView.setUint16(offset + 6, part.height, false);
    bodyView.setUint32(offset + 8, part.jpeg.length, false);
    offset += PART_HEADER_BYTES;
  }

  // Write JPEG data sequentially after all part headers
  let jpegWriteOffset = offset;
  for (const part of parts) {
    body.set(part.jpeg, jpegWriteOffset);
    jpegWriteOffset += part.jpeg.length;
  }

  const chunks: ArrayBuffer[] = [];
  // First message: header + first chunk of body (up to CHUNK_BYTES)
  const firstChunkSize = Math.min(body.length, CHUNK_BYTES);
  const firstMessage = new Uint8Array(HEADER_BYTES + firstChunkSize);
  firstMessage.set(new Uint8Array(header), 0);
  firstMessage.set(body.slice(0, firstChunkSize), HEADER_BYTES);
  chunks.push(firstMessage.buffer);

  // Remaining chunks
  for (let chunkOffset = firstChunkSize; chunkOffset < body.length; chunkOffset += CHUNK_BYTES) {
    const slice = body.slice(chunkOffset, chunkOffset + CHUNK_BYTES);
    chunks.push(slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength));
  }
  return chunks;
}

/** Creates a tiny data chunk (1 byte) for testing out-of-order scenarios. */
export function createTinyChunk(): ArrayBuffer {
  return new Uint8Array([0xff]).buffer;
}

export const defaultLimits: ScreenFrameLimits = { width: 1920, height: 1080 };
