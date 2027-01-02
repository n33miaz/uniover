import { describe, it, expect, beforeEach } from 'vitest';
import { ScreenViewerFrameAssembler, ScreenViewerFrame } from './screen-frame';
import {
  HEADER_BYTES,
  CHUNK_BYTES,
  MAX_CHUNKS,
  MAX_SIDE,
  createJpeg,
  createFrameChunks,
  createBlocksFrameChunks,
  defaultLimits,
} from './screen-frame-test-kit';

describe('ScreenViewerFrameAssembler', () => {
  let assembler: ScreenViewerFrameAssembler;

  beforeEach(() => {
    assembler = new ScreenViewerFrameAssembler();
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
      expect(() => assembler.push(largeChunk, defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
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
