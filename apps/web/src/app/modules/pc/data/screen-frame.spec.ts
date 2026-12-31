/// <reference types="node" />
import { describe, it, expect, beforeEach } from 'vitest';
import {
  ScreenViewerFrameAssembler,
  ScreenFrameLimits,
  ScreenViewerFrame,
} from './screen-frame';

// Local copies of non-exported constants from screen-frame.ts
const HEADER_BYTES = 16;
const MAGIC = 0x554f5346; // "UOSF"
const VERSION = 1;
const BLOCKS_VERSION = 2;
const MAX_PARTS = 255;
const MAX_JPEG_BYTES = 8 * 1024 ** 2;
const CHUNK_BYTES = 16 * 1024;
const MAX_CHUNKS = Math.ceil((HEADER_BYTES + MAX_JPEG_BYTES) / CHUNK_BYTES);
const MAX_SIDE = 16_384;
const PARTS_HEADER_BYTES = 4;
const PART_HEADER_BYTES = 12;

/** Creates a minimal valid JPEG buffer with SOF marker containing the given dimensions. */
function createJpeg(width: number, height: number): Uint8Array {
  // JPEG header: SOI (0xFFD8) + SOF0 (0xFFC0) + length (2) + precision (1) + height (2) + width (2) + components (1) + 3*components
  const components = 3; // Y, Cb, Cr
  const sofLength = 8 + 3 * components; // 17 bytes
  const buffer = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    (sofLength >> 8) & 0xff, sofLength & 0xff, // length
    8, // precision
    (height >> 8) & 0xff, height & 0xff, // height
    (width >> 8) & 0xff, width & 0xff, // width
    components,
    // Component 1: Y
    1, 0x11, 0,
    // Component 2: Cb
    2, 0x11, 1,
    // Component 3: Cr
    3, 0x11, 1,
  ]);
  return buffer;
}

/** Creates a JPEG padded to a specific size (for multi-chunk testing). */
function createPaddedJpeg(width: number, height: number, targetSize: number): Uint8Array {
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
function createFrameChunks(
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
function createBlocksFrameChunks(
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
function createTinyChunk(): ArrayBuffer {
  return new Uint8Array([0xff]).buffer;
}

describe('ScreenViewerFrameAssembler', () => {
  let assembler: ScreenViewerFrameAssembler;
  const defaultLimits: ScreenFrameLimits = { width: 1920, height: 1080 };

  beforeEach(() => {
    assembler = new ScreenViewerFrameAssembler();
  });

  describe('normal single-frame reassembly', () => {
    it('assembles a complete frame from header + one chunk', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }

      expect(result).not.toBeNull();
      expect(result!.sequence).toBe(1);
      expect(result!.width).toBe(800);
      expect(result!.height).toBe(600);
      expect(result!.chunks.length).toBe(chunks.length);
      expect(result!.wireBytes).toBe(HEADER_BYTES + jpeg.length);
    });

    it('assembles a frame split across multiple chunks', () => {
      // Use a JPEG larger than CHUNK_BYTES to force multiple chunks
      const jpeg = createPaddedJpeg(1920, 1080, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(2, 1920, 1080, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }

      expect(result).not.toBeNull();
      expect(result!.sequence).toBe(2);
      expect(result!.width).toBe(1920);
      expect(result!.height).toBe(1080);
      expect(result!.wireBytes).toBe(HEADER_BYTES + jpeg.length);
    });

    it('returns null for intermediate chunks', () => {
      const jpeg = createPaddedJpeg(800, 600, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(3, 800, 600, jpeg);

      for (let i = 0; i < chunks.length - 1; i++) {
        expect(assembler.push(chunks[i], defaultLimits)).toBeNull();
      }
      expect(assembler.push(chunks[chunks.length - 1], defaultLimits)).not.toBeNull();
    });
  });

  describe('out-of-order and duplicate chunks', () => {
    it('throws on out-of-order chunks (header not first)', () => {
      // Send a tiny data chunk first (no header)
      expect(() => assembler.push(createTinyChunk(), defaultLimits)).toThrow('quadro sem imagem');
    });

    it('throws when data chunk arrives before header', () => {
      // Send a data chunk first
      expect(() => assembler.push(createTinyChunk(), defaultLimits)).toThrow('quadro sem imagem');
    });

    it('rejects duplicate data chunk during assembly', () => {
      // Use a JPEG that requires multiple chunks so first push doesn't complete
      const jpeg = createPaddedJpeg(800, 600, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      // Send first message (header + first chunk)
      assembler.push(chunks[0], defaultLimits);
      // Send first data chunk
      assembler.push(chunks[1], defaultLimits);
      // Duplicate the same data chunk
      expect(() => assembler.push(chunks[1], defaultLimits)).toThrow('pedaço de quadro inválido');
    });

    it('handles duplicate data chunks during assembly', () => {
      const jpeg = createPaddedJpeg(800, 600, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      assembler.push(chunks[0], defaultLimits);
      assembler.push(chunks[1], defaultLimits);
      // Duplicate the same data chunk
      expect(() => assembler.push(chunks[1], defaultLimits)).toThrow('pedaço de quadro inválido');
    });
  });

  describe('limits and boundaries', () => {
    it('accepts max width and height within limits', () => {
      const jpeg = createJpeg(1920, 1080);
      const chunks = createFrameChunks(1, 1920, 1080, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }
      expect(result).not.toBeNull();
    });

    it('rejects width exceeding MAX_SIDE', () => {
      const jpeg = createJpeg(MAX_SIDE + 1, 100);
      const chunks = createFrameChunks(1, MAX_SIDE + 1, 100, jpeg);

      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects height exceeding MAX_SIDE', () => {
      const jpeg = createJpeg(100, MAX_SIDE + 1);
      const chunks = createFrameChunks(1, 100, MAX_SIDE + 1, jpeg);

      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects dimensions exceeding MAX_PIXELS', () => {
      const jpeg = createJpeg(1920, 4321); // 1920 * 4321 > MAX_PIXELS
      const chunks = createFrameChunks(1, 1920, 4321, jpeg);

      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects JPEG exceeding MAX_JPEG_BYTES', () => {
      const largeJpeg = new Uint8Array(MAX_JPEG_BYTES + 1);
      largeJpeg.set(createJpeg(100, 100));
      const chunks = createFrameChunks(1, 100, 100, largeJpeg);

      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects chunk when MAX_CHUNKS limit reached', () => {
      // The MAX_CHUNKS limit (frame.chunks.length >= MAX_CHUNKS) can only be triggered
      // by sending more data chunks than the JPEG declares, since MAX_JPEG_BYTES
      // limits the maximum JPEG to 512 data chunks (MAX_CHUNKS = 513).
      // This is already tested by "rejects data exceeding declared JPEG size".
      // Here we verify the specific error message for the limit.
      const jpeg = createPaddedJpeg(800, 600, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      assembler.push(chunks[0], defaultLimits);
      assembler.push(chunks[1], defaultLimits);
      // Send extra chunk beyond declared size - should hit MAX_CHUNKS or size limit
      const extraChunk = new Uint8Array(CHUNK_BYTES).buffer;
      expect(() => assembler.push(extraChunk, defaultLimits)).toThrow('pedaço de quadro inválido');
    });

    it('rejects zero width or height', () => {
      const jpeg = createJpeg(0, 100);
      const chunks = createFrameChunks(1, 0, 100, jpeg);
      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow('cabeçalho de quadro inválido');

      const jpeg2 = createJpeg(100, 0);
      const chunks2 = createFrameChunks(1, 100, 0, jpeg2);
      expect(() => assembler.push(chunks2[0], defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects frame larger than provided limits', () => {
      const jpeg = createJpeg(1920, 1080);
      const chunks = createFrameChunks(1, 1920, 1080, jpeg);
      const smallLimits: ScreenFrameLimits = { width: 800, height: 600 };

      expect(() => assembler.push(chunks[0], smallLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('accepts number limits (maxWidth only)', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, 1920); // number limit = maxWidth
      }
      expect(result).not.toBeNull();
    });
  });

  describe('invalid headers and protocol errors', () => {
    it('rejects wrong magic bytes', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);
      const badHeader = new Uint8Array(chunks[0]);
      badHeader[0] = 0x00; // corrupt magic
      expect(() => assembler.push(badHeader.buffer, defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects unsupported version', () => {
      const jpeg = createJpeg(800, 600);
      const header = new ArrayBuffer(HEADER_BYTES);
      const view = new DataView(header);
      view.setUint32(0, MAGIC, false);
      view.setUint8(4, 99); // unsupported version
      view.setUint16(6, 800, false);
      view.setUint16(8, 600, false);
      view.setUint16(10, 1, false);
      view.setUint32(12, jpeg.length, false);

      // Need to add at least 1 byte of JPEG data to pass the length check
      const msg = new Uint8Array(HEADER_BYTES + 1);
      msg.set(new Uint8Array(header), 0);
      msg[HEADER_BYTES] = 0xff;
      expect(() => assembler.push(msg.buffer, defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects header without JPEG (too short)', () => {
      const header = new ArrayBuffer(HEADER_BYTES);
      const view = new DataView(header);
      view.setUint32(0, MAGIC, false);
      view.setUint8(4, VERSION);
      view.setUint16(6, 800, false);
      view.setUint16(8, 600, false);
      view.setUint16(10, 1, false);
      view.setUint32(12, 100, false); // claims 100 bytes but none follow

      expect(() => assembler.push(header, defaultLimits)).toThrow('quadro sem imagem');
    });

    it('rejects zero JPEG bytes', () => {
      const header = new ArrayBuffer(HEADER_BYTES);
      const view = new DataView(header);
      view.setUint32(0, MAGIC, false);
      view.setUint8(4, VERSION);
      view.setUint16(6, 800, false);
      view.setUint16(8, 600, false);
      view.setUint16(10, 1, false);
      view.setUint32(12, 0, false);

      // Add 1 byte to pass length check
      const msg = new Uint8Array(HEADER_BYTES + 1);
      msg.set(new Uint8Array(header), 0);
      msg[HEADER_BYTES] = 0xff;
      expect(() => assembler.push(msg.buffer, defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects empty data chunk during assembly', () => {
      const jpeg = createPaddedJpeg(800, 600, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      assembler.push(chunks[0], defaultLimits);
      expect(() => assembler.push(new ArrayBuffer(0), defaultLimits)).toThrow('pedaço de quadro inválido');
    });

    it('rejects data exceeding declared JPEG size during assembly', () => {
      const jpeg = createPaddedJpeg(800, 600, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      assembler.push(chunks[0], defaultLimits);
      // Send one data chunk (not the last)
      assembler.push(chunks[1], defaultLimits);
      // Now send one more chunk that would exceed the declared size
      const tooMuch = new ArrayBuffer(CHUNK_BYTES);
      expect(() => assembler.push(tooMuch, defaultLimits)).toThrow('pedaço de quadro inválido');
    });

    it('rejects JPEG dimensions not matching header', () => {
      // Create JPEG with different dimensions than header
      const jpeg = createJpeg(400, 300); // JPEG says 400x300
      const chunks = createFrameChunks(1, 800, 600, jpeg); // Header says 800x600

      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits);
        }
      }).toThrow('JPEG diverge do cabeçalho');
    });
  });

  describe('frame with parts (blocks version)', () => {
    it('assembles frame with changed rectangles', () => {
      // JPEG dimensions must match rectangle dimensions
      const partJpeg1 = createJpeg(100, 100);
      const partJpeg2 = createJpeg(50, 50);
      const parts = [
        { x: 10, y: 20, width: 100, height: 100, jpeg: partJpeg1 },
        { x: 200, y: 300, width: 50, height: 50, jpeg: partJpeg2 },
      ];
      const chunks = createBlocksFrameChunks(1, 800, 600, 0, parts);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits, 0);
      }

      expect(result).not.toBeNull();
      expect(result!.parts).toBeDefined();
      expect(result!.parts!.length).toBe(2);
      expect(result!.parts![0]).toEqual({
        x: 10,
        y: 20,
        width: 100,
        height: 100,
        chunks: [expect.any(ArrayBuffer)],
      });
    });

    it('rejects blocks version without base', () => {
      const partJpeg = createJpeg(100, 100);
      const parts = [{ x: 10, y: 20, width: 100, height: 100, jpeg: partJpeg }];
      const chunks = createBlocksFrameChunks(1, 800, 600, 0, parts);

      // Without base, the frame version is BLOCKS_VERSION but base is undefined
      // The code checks: if (frame.version === BLOCKS_VERSION && base !== undefined)
      // So it falls through to normal JPEG validation which will fail
      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits); // no base provided
        }
      }).toThrow('cabeçalho de quadro inválido');
    });

    it('rejects invalid base in parts', () => {
      const partJpeg = createJpeg(100, 100);
      const parts = [{ x: 10, y: 20, width: 100, height: 100, jpeg: partJpeg }];
      const chunks = createBlocksFrameChunks(1, 800, 600, 5, parts); // base=5

      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits, 0); // base=0 mismatch
        }
      }).toThrow('base do quadro inválida');
    });

    it('rejects zero parts', () => {
      const bodySize = 4; // base + count(0)
      const header = new ArrayBuffer(HEADER_BYTES);
      const view = new DataView(header);
      view.setUint32(0, MAGIC, false);
      view.setUint8(4, BLOCKS_VERSION);
      view.setUint16(6, 800, false);
      view.setUint16(8, 600, false);
      view.setUint16(10, 1, false);
      view.setUint32(12, bodySize, false);

      const body = new Uint8Array(bodySize);
      new DataView(body.buffer).setUint16(0, 0, false); // base
      new DataView(body.buffer).setUint16(2, 0, false); // count = 0

      // First message: header + body
      const firstMessage = new Uint8Array(HEADER_BYTES + bodySize);
      firstMessage.set(new Uint8Array(header), 0);
      firstMessage.set(body, HEADER_BYTES);

      const chunks: ArrayBuffer[] = [firstMessage.buffer];

      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits, 0);
        }
      }).toThrow('retângulos inválidos');
    });

    it('rejects too many parts', () => {
      const parts: { x: number; y: number; width: number; height: number; jpeg: Uint8Array }[] = [];
      for (let i = 0; i < MAX_PARTS + 1; i++) {
        parts.push({ x: i * 10, y: 0, width: 10, height: 10, jpeg: createJpeg(10, 10) });
      }
      const chunks = createBlocksFrameChunks(1, 800, 600, 0, parts);

      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits, 0);
        }
      }).toThrow('retângulos inválidos');
    });

    it('rejects part outside image bounds', () => {
      const partJpeg = createJpeg(100, 100);
      const parts = [{ x: 750, y: 550, width: 100, height: 100, jpeg: partJpeg }]; // exceeds 800x600
      const chunks = createBlocksFrameChunks(1, 800, 600, 0, parts);

      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits, 0);
        }
      }).toThrow('retângulo inválido');
    });

    it('rejects overlapping parts (total pixels exceed image)', () => {
      // Two parts each covering the full image (800x600) = 2 * 480,000 = 960,000 > 480,000
      const partJpeg = createJpeg(800, 600);
      const parts = [
        { x: 0, y: 0, width: 800, height: 600, jpeg: partJpeg },
        { x: 0, y: 0, width: 800, height: 600, jpeg: createJpeg(800, 600) },
      ];
      const chunks = createBlocksFrameChunks(1, 800, 600, 0, parts);

      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits, 0);
        }
      }).toThrow('retângulo inválido');
    });

    it('rejects JPEG dimensions not matching part rectangle', () => {
      const partJpeg = createJpeg(50, 50); // JPEG is 50x50
      const parts = [{ x: 10, y: 20, width: 100, height: 100, jpeg: partJpeg }]; // part says 100x100
      const chunks = createBlocksFrameChunks(1, 800, 600, 0, parts);

      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits, 0);
        }
      }).toThrow('JPEG diverge do retângulo');
    });

    it('rejects extra bytes after parts', () => {
      const partJpeg = createJpeg(100, 100);
      const parts = [{ x: 10, y: 20, width: 100, height: 100, jpeg: partJpeg }];

      // Create frame with extra trailing bytes
      const count = parts.length;
      const bodySize = PARTS_HEADER_BYTES + count * PART_HEADER_BYTES + partJpeg.length + 10; // +10 extra

      const header = new ArrayBuffer(HEADER_BYTES);
      const view = new DataView(header);
      view.setUint32(0, MAGIC, false);
      view.setUint8(4, BLOCKS_VERSION);
      view.setUint16(6, 800, false);
      view.setUint16(8, 600, false);
      view.setUint16(10, 1, false);
      view.setUint32(12, bodySize, false);

      const body = new Uint8Array(bodySize);
      let offset = 0;
      const bodyView = new DataView(body.buffer);
      bodyView.setUint16(offset, 0, false);
      offset += 2;
      bodyView.setUint16(offset, count, false);
      offset += 2;

      bodyView.setUint16(offset, 10, false);
      bodyView.setUint16(offset + 2, 20, false);
      bodyView.setUint16(offset + 4, 100, false);
      bodyView.setUint16(offset + 6, 100, false);
      bodyView.setUint32(offset + 8, partJpeg.length, false);
      offset += PART_HEADER_BYTES;

      body.set(partJpeg, offset);
      // Extra 10 bytes at the end

      // First message: header + first chunk of body
      const firstChunkSize = Math.min(body.length, CHUNK_BYTES);
      const firstMessage = new Uint8Array(HEADER_BYTES + firstChunkSize);
      firstMessage.set(new Uint8Array(header), 0);
      firstMessage.set(body.slice(0, firstChunkSize), HEADER_BYTES);

      const chunks: ArrayBuffer[] = [firstMessage.buffer];
      for (let chunkOffset = firstChunkSize; chunkOffset < body.length; chunkOffset += CHUNK_BYTES) {
        const slice = body.slice(chunkOffset, chunkOffset + CHUNK_BYTES);
        chunks.push(slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength));
      }

      expect(() => {
        for (const chunk of chunks) {
          assembler.push(chunk, defaultLimits, 0);
        }
      }).toThrow('sobra no quadro');
    });
  });

  describe('reset behavior', () => {
    it('starts fresh after successful frame', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }
      expect(result).not.toBeNull();

      // New frame should work
      const jpeg2 = createJpeg(400, 300);
      const chunks2 = createFrameChunks(2, 400, 300, jpeg2);

      let result2: ScreenViewerFrame | null = null;
      for (const chunk of chunks2) {
        result2 = assembler.push(chunk, defaultLimits);
      }
      expect(result2).not.toBeNull();
      expect(result2!.sequence).toBe(2);
    });

    it('resets after protocol error during assembly', () => {
      const jpeg = createPaddedJpeg(800, 600, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      assembler.push(chunks[0], defaultLimits);
      // Send empty chunk to trigger error
      expect(() => assembler.push(new ArrayBuffer(0), defaultLimits)).toThrow('pedaço de quadro inválido');

      // Should be able to start new frame
      const jpeg2 = createJpeg(400, 300);
      const chunks2 = createFrameChunks(2, 400, 300, jpeg2);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks2) {
        result = assembler.push(chunk, defaultLimits);
      }
      expect(result).not.toBeNull();
    });

    it('resets after invalid header', () => {
      const badHeader = new ArrayBuffer(HEADER_BYTES);
      const view = new DataView(badHeader);
      view.setUint32(0, 0x00000000, false); // wrong magic
      view.setUint8(4, VERSION);
      view.setUint16(6, 800, false);
      view.setUint16(8, 600, false);
      view.setUint16(10, 1, false);
      view.setUint32(12, 100, false);

      // Add 1 byte to pass length check
      const msg = new Uint8Array(HEADER_BYTES + 1);
      msg.set(new Uint8Array(badHeader), 0);
      msg[HEADER_BYTES] = 0xff;
      expect(() => assembler.push(msg.buffer, defaultLimits)).toThrow('cabeçalho de quadro inválido');

      // Should be able to start new frame
      const jpeg = createJpeg(400, 300);
      const chunks = createFrameChunks(1, 400, 300, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }
      expect(result).not.toBeNull();
    });
  });

  describe('edge cases', () => {
    it('handles JPEG with only SOI and SOF (no SOS/EOI)', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }
      expect(result).not.toBeNull();
    });

    it('handles maximum chunks exactly at limit', () => {
      // Create JPEG that requires MAX_CHUNKS - 1 data chunks (first message has header + 1 chunk)
      const jpegSize = (MAX_CHUNKS - 1) * CHUNK_BYTES;
      const jpeg = new Uint8Array(jpegSize);
      jpeg.set(createJpeg(100, 100)); // Valid SOF at start
      const chunks = createFrameChunks(1, 100, 100, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }
      expect(result).not.toBeNull();
    });

    it('rejects data chunk without header after reset', () => {
      // Complete a frame first
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);
      for (const chunk of chunks) {
        assembler.push(chunk, defaultLimits);
      }
      // Assembler is now reset. A data chunk without header should be rejected.
      // Small chunk (<= HEADER_BYTES) gets "quadro sem imagem"
      const tinyChunk = new Uint8Array(1).buffer;
      expect(() => assembler.push(tinyChunk, defaultLimits)).toThrow('quadro sem imagem');
      // Large chunk (> HEADER_BYTES) gets "cabeçalho de quadro inválido" (fails magic/version)
      const largeChunk = new Uint8Array(CHUNK_BYTES).buffer;
      expect(() => assembler.push(largeChunk, defaultLimits)).toThrow('cabeçalho de quadro inválido');
    });

    it('preserves sequence number from header', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(42, 800, 600, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }
      expect(result!.sequence).toBe(42);
    });

    it('calculates wireBytes correctly (header + JPEG)', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }
      expect(result!.wireBytes).toBe(HEADER_BYTES + jpeg.length);
    });

    it('returns chunks without header in result', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits);
      }
      // Result chunks should match the number of messages sent (header merged into first)
      expect(result!.chunks.length).toBe(chunks.length);
    });

    it('handles parts with single chunk JPEG', () => {
      const partJpeg = createJpeg(100, 100);
      const parts = [{ x: 0, y: 0, width: 100, height: 100, jpeg: partJpeg }];
      const chunks = createBlocksFrameChunks(1, 800, 600, 0, parts);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, defaultLimits, 0);
      }
      expect(result!.parts![0].chunks).toHaveLength(1);
    });

    it('handles limits as number (maxWidth only)', () => {
      const jpeg = createJpeg(1000, 1000);
      const chunks = createFrameChunks(1, 1000, 1000, jpeg);

      let result: ScreenViewerFrame | null = null;
      for (const chunk of chunks) {
        result = assembler.push(chunk, 1920); // maxWidth = 1920
      }
      expect(result).not.toBeNull();
    });

    it('rejects when height exceeds MAX_SIDE with number limits', () => {
      const jpeg = createJpeg(100, MAX_SIDE + 1);
      const chunks = createFrameChunks(1, 100, MAX_SIDE + 1, jpeg);

      expect(() => assembler.push(chunks[0], 1920)).toThrow('cabeçalho de quadro inválido');
    });
  });
});