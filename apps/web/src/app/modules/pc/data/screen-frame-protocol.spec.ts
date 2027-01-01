import { describe, it, expect, beforeEach } from 'vitest';
import { ScreenViewerFrameAssembler } from './screen-frame';
import {
  HEADER_BYTES,
  MAGIC,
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

  describe('invalid headers and protocol errors', () => {
    it('rejects wrong magic bytes', () => {
      const jpeg = createJpeg(800, 600);
      const chunks = createFrameChunks(1, 800, 600, jpeg);
      const badHeader = new Uint8Array(chunks[0]);
      badHeader[0] = 0x00; // corrupt magic
      expect(() => assembler.push(badHeader.buffer, defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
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
      expect(() => assembler.push(msg.buffer, defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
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
      expect(() => assembler.push(msg.buffer, defaultLimits)).toThrow(
        'cabeçalho de quadro inválido',
      );
    });

    it('rejects empty data chunk during assembly', () => {
      const jpeg = createPaddedJpeg(800, 600, CHUNK_BYTES * 2 + 100);
      const chunks = createFrameChunks(1, 800, 600, jpeg);

      assembler.push(chunks[0], defaultLimits);
      expect(() => assembler.push(new ArrayBuffer(0), defaultLimits)).toThrow(
        'pedaço de quadro inválido',
      );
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
});
