import { describe, it, expect, beforeEach } from 'vitest';
import { ScreenViewerFrameAssembler, ScreenViewerFrame } from './screen-frame';
import {
  HEADER_BYTES,
  CHUNK_BYTES,
  createJpeg,
  createPaddedJpeg,
  createFrameChunks,
  createTinyChunk,
  defaultLimits,
} from './screen-frame-test-kit';

describe('ScreenViewerFrameAssembler', () => {
  let assembler: ScreenViewerFrameAssembler;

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
});
