import { describe, it, expect, beforeEach } from 'vitest';
import { ScreenViewerFrameAssembler, ScreenViewerFrame } from './screen-frame';
import {
  HEADER_BYTES,
  VERSION,
  CHUNK_BYTES,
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
      expect(() => assembler.push(new ArrayBuffer(0), defaultLimits)).toThrow(
        'pedaço de quadro inválido',
      );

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
      expect(() => assembler.push(msg.buffer, defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );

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
});
