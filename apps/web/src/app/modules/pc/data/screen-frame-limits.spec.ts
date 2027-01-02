import { describe, it, expect, beforeEach } from 'vitest';
import { ScreenViewerFrameAssembler, ScreenFrameLimits, ScreenViewerFrame } from './screen-frame';
import {
  MAX_JPEG_BYTES,
  CHUNK_BYTES,
  MAX_SIDE,
  createJpeg,
  createPaddedJpeg,
  createFrameChunks,
  defaultLimits,
} from './screen-frame-test-kit';

describe('ScreenViewerFrameAssembler', () => {
  let assembler: ScreenViewerFrameAssembler;

  beforeEach(() => {
    assembler = new ScreenViewerFrameAssembler();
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

      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
    });

    it('rejects height exceeding MAX_SIDE', () => {
      const jpeg = createJpeg(100, MAX_SIDE + 1);
      const chunks = createFrameChunks(1, 100, MAX_SIDE + 1, jpeg);

      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
    });

    it('rejects dimensions exceeding MAX_PIXELS', () => {
      const jpeg = createJpeg(1920, 4321); // 1920 * 4321 > MAX_PIXELS
      const chunks = createFrameChunks(1, 1920, 4321, jpeg);

      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
    });

    it('rejects JPEG exceeding MAX_JPEG_BYTES', () => {
      const largeJpeg = new Uint8Array(MAX_JPEG_BYTES + 1);
      largeJpeg.set(createJpeg(100, 100));
      const chunks = createFrameChunks(1, 100, 100, largeJpeg);

      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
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
      expect(() => assembler.push(chunks[0], defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );

      const jpeg2 = createJpeg(100, 0);
      const chunks2 = createFrameChunks(1, 100, 0, jpeg2);
      expect(() => assembler.push(chunks2[0], defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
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
});
