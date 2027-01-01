import { ScreenViewerFrameAssembler } from './screen-viewer';
import { frameBytes, JPEG, VIEW } from './screen-viewer-test-kit';

describe('ScreenViewerFrameAssembler', () => {
  it('assembles a frame split across messages', () => {
    const assembler = new ScreenViewerFrameAssembler();
    const packet = frameBytes(3, JPEG);
    expect(assembler.push(packet.slice(0, 21), VIEW.width)).toBeNull();
    expect(assembler.push(packet.slice(21, 31), VIEW.width)).toBeNull();
    const frame = assembler.push(packet.slice(31), VIEW.width);
    expect(frame).toMatchObject({
      sequence: 3,
      width: 640,
      height: 360,
      wireBytes: packet.byteLength,
    });
    expect(frame?.chunks.reduce((n, c) => n + c.byteLength, 0)).toBe(JPEG.length);
  });

  it('returns a frame that fits in one message', () => {
    expect(new ScreenViewerFrameAssembler().push(frameBytes(1, JPEG), VIEW.width)).toMatchObject({
      sequence: 1,
    });
  });

  it('requires the UOSF header: a bare JPEG is refused', () => {
    const jpeg = new Uint8Array(64);
    jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
    expect(() => new ScreenViewerFrameAssembler().push(jpeg.buffer, VIEW.width)).toThrow(
      'cabeçalho',
    );
  });

  it('refuses another version', () => {
    expect(() =>
      new ScreenViewerFrameAssembler().push(frameBytes(1, JPEG, { version: 2 }), VIEW.width),
    ).toThrow('cabeçalho');
  });

  it('rejects a wrong magic, an empty frame and an overflowing chunk', () => {
    const assembler = new ScreenViewerFrameAssembler();
    expect(() => assembler.push(frameBytes(1, [1], { magic: 1 }), VIEW.width)).toThrow();
    expect(() => assembler.push(new Uint8Array(16).buffer, VIEW.width)).toThrow();
    assembler.push(frameBytes(1, [1, 2], { size: 3 }), VIEW.width);
    expect(() => assembler.push(new Uint8Array(5).buffer, VIEW.width)).toThrow();
    // Depois do erro o montador volta a esperar um cabeçalho.
    expect(assembler.push(frameBytes(2, JPEG), VIEW.width)).toMatchObject({ sequence: 2 });
  });

  it('recusa dimensões divergentes, JPEG sem SOF e segmentos truncados', () => {
    const assembler = new ScreenViewerFrameAssembler();
    expect(() => assembler.push(frameBytes(1, JPEG, { height: 361 }), VIEW.width)).toThrow(
      'diverge',
    );
    expect(() => assembler.push(frameBytes(1, [0xff, 0xd8, 0xff, 0xd9]), VIEW.width)).toThrow(
      'sem dimensões',
    );
    expect(() => assembler.push(frameBytes(1, JPEG.slice(0, 17)), VIEW.width)).toThrow('segmento');
  });

  it('limita largura ao pedido e pixels ao teto, aceitando 8K em retrato reduzido', () => {
    const assembler = new ScreenViewerFrameAssembler();
    expect(() => assembler.push(frameBytes(1, JPEG), 639)).toThrow('cabeçalho');
    expect(() => assembler.push(frameBytes(1, JPEG, { width: 1920, height: 4321 }), 1920)).toThrow(
      'cabeçalho',
    );
    const portrait = JPEG.slice();
    portrait.splice(13, 4, 0x0d, 0x55, 0x07, 0x80);
    expect(
      assembler.push(frameBytes(1, portrait, { width: 1920, height: 3413 }), 1920),
    ).toMatchObject({ width: 1920, height: 3413 });
  });

  it('recusa continuação vazia e o fragmento 514 mesmo abaixo de 8 MiB', () => {
    const assembler = new ScreenViewerFrameAssembler();
    const first = frameBytes(1, [1], { size: 514 });
    expect(assembler.push(first, VIEW.width)).toBeNull();
    expect(() => assembler.push(new ArrayBuffer(0), VIEW.width)).toThrow('pedaço');
    expect(assembler.push(first, VIEW.width)).toBeNull();
    for (let i = 1; i < 513; i++) {
      expect(assembler.push(new ArrayBuffer(1), VIEW.width)).toBeNull();
    }
    expect(() => assembler.push(new ArrayBuffer(1), VIEW.width)).toThrow('pedaço');
  });

  it('aceita os 513 fragmentos de um JPEG de 8 MiB enviado em blocos de 16 KiB', () => {
    const assembler = new ScreenViewerFrameAssembler();
    const size = 8 * 1024 ** 2;
    const chunkBytes = 16 * 1024;
    const packet = new Uint8Array(16 + size);
    packet.set(new Uint8Array(frameBytes(1, JPEG, { size })));
    for (let offset = 0; offset < size; offset += chunkBytes) {
      expect(
        assembler.push(packet.buffer.slice(offset, offset + chunkBytes), VIEW.width),
      ).toBeNull();
    }
    expect(assembler.push(packet.buffer.slice(size), VIEW.width)?.chunks).toHaveLength(513);
  });
});

/** A JPEG of `width` x `height` as far as its header goes. */
function jpegOf(width: number, height: number): number[] {
  const jpeg = JPEG.slice();
  jpeg.splice(13, 4, height >> 8, height & 255, width >> 8, width & 255);
  return jpeg;
}

interface Rectangle {
  readonly at: readonly [x: number, y: number, width: number, height: number];
  readonly jpeg?: number[];
  readonly size?: number;
}

/** The body of version 2: base, count, the table of rectangles and one JPEG for each. */
function blocksBytes(
  rectangles: readonly Rectangle[],
  { base = 4, count = rectangles.length, header = {}, tail = [] as number[] } = {},
): ArrayBuffer {
  const jpegs = rectangles.map(({ at, jpeg }) => jpeg ?? jpegOf(at[2], at[3]));
  const table = new DataView(new ArrayBuffer(4 + 12 * rectangles.length));
  table.setUint16(0, base);
  table.setUint16(2, count);
  rectangles.forEach(({ at, size }, index) => {
    at.forEach((value, field) => table.setUint16(4 + 12 * index + 2 * field, value));
    table.setUint32(12 + 12 * index, size ?? jpegs[index]!.length);
  });
  return frameBytes(5, [...new Uint8Array(table.buffer), ...jpegs.flat(), ...tail], {
    version: 2,
    ...header,
  });
}

describe('ScreenViewerFrameAssembler with the blocks that changed', () => {
  const push = (packet: ArrayBuffer, base: number | undefined = 4) =>
    new ScreenViewerFrameAssembler().push(packet, VIEW.width, base);

  it('reads each rectangle with its own JPEG, also split across messages', () => {
    const packet = blocksBytes([{ at: [128, 0, 256, 128] }, { at: [512, 256, 128, 104] }]);
    const assembler = new ScreenViewerFrameAssembler();
    expect(assembler.push(packet.slice(0, 30), VIEW.width, 4)).toBeNull();
    const frame = assembler.push(packet.slice(30), VIEW.width, 4);

    expect(frame).toMatchObject({
      sequence: 5,
      width: 640,
      height: 360,
      wireBytes: packet.byteLength,
    });
    expect(frame?.parts).toMatchObject([
      { x: 128, y: 0, width: 256, height: 128 },
      { x: 512, y: 256, width: 128, height: 104 },
    ]);
    expect(frame?.parts?.map(({ chunks }) => [...new Uint8Array(chunks[0]!)])).toEqual([
      jpegOf(256, 128),
      jpegOf(128, 104),
    ]);
  });

  it('refuses blocks nobody asked for, or over another base', () => {
    const packet = blocksBytes([{ at: [0, 0, 128, 128] }]);
    expect(() => new ScreenViewerFrameAssembler().push(packet, VIEW.width)).toThrow('cabeçalho');
    expect(() => push(packet, 3)).toThrow('base');
  });

  it('still takes a whole image when it named a base', () => {
    const frame = push(frameBytes(6, JPEG));
    expect(frame).toMatchObject({ sequence: 6 });
    expect(frame?.parts).toBeUndefined();
  });

  it.each<[string, Rectangle]>([
    ['past the right edge', { at: [513, 0, 128, 128] }],
    ['past the bottom edge', { at: [0, 256, 128, 105] }],
    ['with no width', { at: [0, 0, 0, 128] }],
    ['with no height', { at: [0, 0, 128, 0] }],
    ['with no bytes', { at: [0, 0, 128, 128], jpeg: [] }],
    ['with more bytes than came', { at: [0, 0, 128, 128], size: 24 }],
    ['with a JPEG of another size', { at: [0, 0, 128, 128], jpeg: jpegOf(4096, 4096) }],
  ])('refuses a rectangle %s', (_, rectangle) => {
    expect(() => push(blocksBytes([rectangle]))).toThrow();
  });

  it('refuses a wrong count, a cut table and bytes left over', () => {
    const one: Rectangle[] = [{ at: [0, 0, 128, 128] }];
    expect(() => push(blocksBytes([]))).toThrow();
    expect(() => push(blocksBytes(one, { count: 256 }))).toThrow();
    expect(() => push(blocksBytes(one, { tail: [0] }))).toThrow();
    for (const cut of [[0], [0, 4], [0, 4, 0]]) {
      expect(() => push(frameBytes(5, cut, { version: 2 }))).toThrow('retângulos inválidos');
    }
    expect(() => push(frameBytes(5, [0, 4, 0, 1, 0, 0], { version: 2 }))).toThrow();
  });

  it('keeps the limits of bytes and pixels for the sum of the rectangles', () => {
    const whole: Rectangle = { at: [0, 0, 640, 360] };
    expect(push(blocksBytes([whole]))?.parts).toHaveLength(1);
    expect(() => push(blocksBytes([whole, { at: [0, 0, 1, 1] }]))).toThrow();
    const header = { size: 8 * 1024 ** 2 + 1 };
    expect(() => push(blocksBytes([whole], { header }))).toThrow('cabeçalho');
  });
});
