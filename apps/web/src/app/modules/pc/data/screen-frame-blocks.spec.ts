import { describe, it, expect, beforeEach } from 'vitest';
import { ScreenViewerFrameAssembler, ScreenViewerFrame } from './screen-frame';
import {
  HEADER_BYTES,
  MAGIC,
  BLOCKS_VERSION,
  MAX_PARTS,
  CHUNK_BYTES,
  PARTS_HEADER_BYTES,
  PART_HEADER_BYTES,
  createJpeg,
  createBlocksFrameChunks,
  defaultLimits,
} from './screen-frame-test-kit';

describe('ScreenViewerFrameAssembler', () => {
  let assembler: ScreenViewerFrameAssembler;

  beforeEach(() => {
    assembler = new ScreenViewerFrameAssembler();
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
      for (
        let chunkOffset = firstChunkSize;
        chunkOffset < body.length;
        chunkOffset += CHUNK_BYTES
      ) {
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
});
