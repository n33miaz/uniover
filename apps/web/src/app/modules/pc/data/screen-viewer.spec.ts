/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  SCREEN_FPS,
  SCREEN_HIGH_RTT_MS,
  SCREEN_NORMAL_RTT_MS,
  ScreenFrameLoop,
  ScreenViewerFrameAssembler,
  parseViewerMessage,
  type ScreenViewRequest,
} from './screen-viewer';

const VIEW: ScreenViewRequest = { monitor: 1, width: 1280 };
// SOI, APP0, SOF0 de 640 × 360 com um componente e EOI.
const JPEG = [
  0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 1, 104, 2, 128, 1, 1, 0x11, 0, 0xff,
  0xd9,
];

/** Um quadro no formato do PC: `>4sBBHHHI` (marca, versão, reservado, largura, altura, sequência, tamanho). */
function frameBytes(
  sequence: number,
  jpeg: number[],
  header: Record<string, number> = {},
): ArrayBuffer {
  const h = {
    magic: 0x554f5346,
    version: 1,
    flags: 0,
    width: 640,
    height: 360,
    size: jpeg.length,
    ...header,
  };
  const bytes = new Uint8Array(16 + jpeg.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, h['magic']);
  view.setUint8(4, h['version']);
  view.setUint8(5, h['flags']);
  view.setUint16(6, h['width']);
  view.setUint16(8, h['height']);
  view.setUint16(10, sequence);
  view.setUint32(12, h['size']);
  bytes.set(jpeg, 16);
  return bytes.buffer;
}

describe('parseViewerMessage', () => {
  it('reads the monitor list sent first by the PC', () => {
    const text =
      '{"k":"s.mon","monitors":[{"id":1,"width":1920,"height":1080,"primary":true},' +
      '{"id":2,"width":1280,"height":1024,"primary":false}]}';
    expect(parseViewerMessage(text)).toEqual({
      k: 's.mon',
      monitors: [
        { id: 1, width: 1920, height: 1080, primary: true },
        { id: 2, width: 1280, height: 1024, primary: false },
      ],
      layout: null,
    });
  });

  it('reads monitor origins (x and y) when present, including negative coordinates', () => {
    const text =
      '{"k":"s.mon","monitors":[' +
      '{"id":1,"width":1920,"height":1080,"primary":true,"x":0,"y":0},' +
      '{"id":2,"width":1280,"height":1024,"primary":false,"x":-1280,"y":-200}' +
      ']}';
    expect(parseViewerMessage(text)).toEqual({
      k: 's.mon',
      monitors: [
        { id: 1, width: 1920, height: 1080, primary: true, x: 0, y: 0 },
        { id: 2, width: 1280, height: 1024, primary: false, x: -1280, y: -200 },
      ],
      layout: null,
    });
  });

  it('accepts left and top as fallback for x and y in monitor origins', () => {
    const text =
      '{"k":"s.mon","monitors":[' +
      '{"id":1,"width":1920,"height":1080,"primary":true,"left":1920,"top":0}' +
      ']}';
    expect(parseViewerMessage(text)).toEqual({
      k: 's.mon',
      monitors: [{ id: 1, width: 1920, height: 1080, primary: true, x: 1920, y: 0 }],
      layout: null,
    });
  });

  it('rejects invalid left or top even when x or y are present', () => {
    for (const monitor of [
      '{"id":1,"width":1920,"height":1080,"primary":true,"x":0,"left":100001}',
      '{"id":1,"width":1920,"height":1080,"primary":true,"y":0,"top":1.5}',
    ]) {
      expect(() => parseViewerMessage(`{"k":"s.mon","monitors":[${monitor}]}`)).toThrow();
    }
  });

  it('reads the layout print the tap sends back, and an older PC without it', () => {
    const monitors = '[{"id":0,"width":1920,"height":1080,"primary":true}]';
    expect(parseViewerMessage(`{"k":"s.mon","monitors":${monitors},"layout":4294967295}`)).toEqual({
      k: 's.mon',
      monitors: [{ id: 0, width: 1920, height: 1080, primary: true }],
      layout: 4294967295,
    });
    expect(parseViewerMessage(`{"k":"s.mon","monitors":${monitors},"layout":null}`)).toMatchObject({
      layout: null,
    });
    for (const bad of ['-1', '4294967296', '1.5', '"7"']) {
      expect(() =>
        parseViewerMessage(`{"k":"s.mon","monitors":${monitors},"layout":${bad}}`),
      ).toThrow();
    }
  });

  it('reads cursor, same and state messages', () => {
    expect(parseViewerMessage('{"k":"s.cur","x":10,"y":20}')).toEqual({
      k: 's.cur',
      cursor: { x: 10, y: 20 },
    });
    expect(parseViewerMessage('{"k":"s.same","crc":4294967295}')).toEqual({
      k: 's.same',
      crc: 4294967295,
    });
    expect(parseViewerMessage('{"k":"s.state","state":"locked"}')).toEqual({
      k: 's.state',
      state: 'locked',
    });
    expect(parseViewerMessage('{"k":"s.state","state":"stopped"}')).toEqual({
      k: 's.state',
      state: 'stopped',
    });
  });

  it.each([
    '{"k":"s.same","crc":1,"extra":1}',
    '{"k":"s.cur","x":1,"y":2,"extra":1}',
    '{"k":"s.state","state":"ok","extra":1}',
    '{"k":"s.stat","bytes":1,"cpu":null,"privateMB":1,"extra":1}',
  ])('rejects unknown keys: %s', (text) => {
    expect(() => parseViewerMessage(text)).toThrow();
  });

  it('reads s.stat, with a null cpu too', () => {
    expect(parseViewerMessage('{"k":"s.stat","bytes":65536,"cpu":12.5,"privateMB":42}')).toEqual({
      k: 's.stat',
      bytes: 65536,
      cpu: 12.5,
      privateMB: 42,
    });
    expect(parseViewerMessage('{"k":"s.stat","bytes":0,"cpu":null,"privateMB":0}')).toMatchObject({
      cpu: null,
    });
  });

  it.each([
    '{"k":"s.stat","bytes":1.5,"cpu":1,"privateMB":1}',
    '{"k":"s.stat","bytes":1,"cpu":-1,"privateMB":1}',
    '{"k":"s.stat","bytes":1,"cpu":"a","privateMB":1}',
    '{"k":"s.stat","bytes":1,"cpu":1,"privateMB":-1}',
    '{"k":"s.stat","bytes":1,"cpu":1}',
  ])('rejects invalid s.stat %s', (text) => {
    expect(() => parseViewerMessage(text)).toThrow();
  });

  it.each(['null', '"a"', 'true', '[]'])(
    'rejects left or top of invalid type even when x and y are present: %s',
    (bad) => {
      const base = '"id":1,"width":10,"height":10,"primary":true';
      for (const monitor of [`{${base},"x":0,"left":${bad}}`, `{${base},"y":0,"top":${bad}}`]) {
        expect(() => parseViewerMessage(`{"k":"s.mon","monitors":[${monitor}]}`)).toThrow();
      }
    },
  );

  describe('contract examples', () => {
    const root = resolve(process.cwd(), '../../contracts/agent/screen/examples');
    // `s.get` goes from the app to the PC: the viewer never parses it.
    const names = (dir: string) =>
      readdirSync(resolve(root, dir))
        .filter((name) => name.endsWith('.json') && !/\.get\.|-get-/.test(name))
        .sort();
    const read = (dir: string, name: string) => readFileSync(resolve(root, dir, name), 'utf8');

    it('finds the examples', () => {
      expect(names('valid').length).toBeGreaterThanOrEqual(5);
      expect(names('invalid').length).toBeGreaterThanOrEqual(8);
    });

    it.each(names('valid'))('accepts valid/%s', (name) => {
      expect(() => parseViewerMessage(read('valid', name))).not.toThrow();
    });

    it.each(names('invalid'))('rejects invalid/%s', (name) => {
      expect(() => parseViewerMessage(read('invalid', name))).toThrow();
    });
  });

  it.each([
    '{"k":"s.mon"}',
    '{"k":"s.mon","width":1920,"height":1080}',
    '{"k":"s.mon","monitors":[]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":0,"height":10,"primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":"a","primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":"a","width":10,"height":10,"primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true},{"id":1,"width":10,"height":10,"primary":false}]}',
    '{"k":"s.mon","monitors":[null]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true}],"extra":1}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"extra":1}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"x":null}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"top":null}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true}],"layout":[]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true}],"layout":false}',
    '{"k":"s.mon","monitors":[{"id":-1,"width":10,"height":10,"primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":2147483648,"width":10,"height":10,"primary":true}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"x":"a"}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"y":1.5}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"x":100001}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"left":"b"}]}',
    '{"k":"s.mon","monitors":[{"id":1,"width":10,"height":10,"primary":true,"top":1.5}]}',
    '{"k":"s.cur","x":"a","y":2}',
    '{"k":"s.cur","x":1}',
    '{"k":"s.state","state":"x"}',
    '{"k":"s.same"}',
    '{"k":"s.same","crc":-1}',
    '{"k":"s.same","crc":4294967296}',
    '{"k":"outra"}',
    'null',
  ])('rejects %s', (text) => {
    expect(() => parseViewerMessage(text)).toThrow();
  });
});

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

describe('ScreenFrameLoop', () => {
  let sent: Record<string, unknown>[];
  let timeouts: number;
  let view: ScreenViewRequest | null;

  const make = (fps = 5) =>
    new ScreenFrameLoop({
      send: (text) => sent.push(JSON.parse(text)),
      view: () => view,
      onTimeout: () => timeouts++,
      fps,
      timeoutMs: 10_000,
      slowMs: 1_000,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    timeouts = 0;
    view = VIEW;
  });
  afterEach(() => vi.useRealTimers());

  it('asks with the fields the PC reads, and resets its counters on the first request only', () => {
    const loop = make(5);
    loop.start();
    expect(sent).toEqual([{ k: 's.get', monitor: 1, width: 1280, fps: 5, marker: 0, reset: true }]);
    loop.answered();
    vi.advanceTimersByTime(250);
    expect(sent[1]).toEqual({
      k: 's.get',
      monitor: 1,
      width: 1280,
      fps: 5,
      marker: 0,
      reset: false,
    });
    loop.stop();
  });

  it('names the image on show as the base, but not while it starts over', () => {
    const asked: boolean[] = [];
    const loop = new ScreenFrameLoop({
      send: (text) => sent.push(JSON.parse(text)),
      view: (reset) => {
        asked.push(reset);
        return { ...VIEW, base: reset ? undefined : 9 };
      },
      onTimeout: () => timeouts++,
    });
    loop.start();
    loop.answered();
    vi.advanceTimersByTime(1_000);
    expect(asked).toEqual([true, false]);
    expect(sent[0]).not.toHaveProperty('base');
    expect(sent[1]).toMatchObject({ reset: false, base: 9 });
  });

  it('asks for one frame at a time and the next only after the answer', () => {
    const loop = make();
    loop.start();
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
    loop.answered();
    vi.advanceTimersByTime(250);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('spaces requests by the frame rate', () => {
    const loop = make(5);
    loop.start();
    vi.advanceTimersByTime(50);
    loop.answered();
    vi.advanceTimersByTime(100);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(60);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('ignores an answer when nothing is pending', () => {
    const loop = make();
    loop.start();
    expect(loop.answered()).toBe(true);
    expect(loop.answered()).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('waits for the monitor size before asking', () => {
    view = null;
    const loop = make();
    loop.start();
    expect(sent).toHaveLength(0);
    view = VIEW;
    loop.start();
    expect(sent).toHaveLength(1);
    expect(sent[0]['reset']).toBe(true);
    loop.stop();
  });

  it('restart with a request pending keeps it and sends the new view only after the answer', () => {
    const loop = make();
    loop.start();
    view = { monitor: 2, width: 640 };
    loop.restart();
    vi.advanceTimersByTime(5_000);
    expect(sent.map((m) => m['width'])).toEqual([1280]);

    expect(loop.answered()).toBe(true);
    vi.advanceTimersByTime(0);
    expect(sent.map((m) => m['width'])).toEqual([1280, 640]);
    expect(sent.map((m) => m['monitor'])).toEqual([1, 2]);
    expect(sent.map((m) => m['reset'])).toEqual([true, true]);
    loop.stop();
  });

  it('restart(lost) drops the pending request, stops its watchdog and asks at once with the new view', () => {
    const loop = make();
    loop.start();
    view = { monitor: 2, width: 640 };
    loop.restart(true);
    expect(sent.map((m) => m['monitor'])).toEqual([1, 2]);
    expect(sent[1]['reset']).toBe(true);
    // O pedido perdido não pode mais gerar timeout; o novo, sim, e só no seu prazo.
    vi.advanceTimersByTime(9_999);
    expect(timeouts).toBe(0);
    vi.advanceTimersByTime(2);
    expect(timeouts).toBe(1);
    loop.stop();
  });

  it('restart(lost) with nothing pending behaves like restart', () => {
    const loop = make();
    loop.start();
    loop.answered();
    loop.restart(true);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('restart with nothing pending asks at once', () => {
    const loop = make();
    loop.start();
    loop.answered();
    view = { monitor: 2, width: 640 };
    loop.restart();
    expect(sent.map((m) => m['width'])).toEqual([1280, 640]);
    expect(sent[1]['monitor']).toBe(2);
    expect(sent[1]['reset']).toBe(true);
    loop.stop();
  });

  it('slows down while the answer is a locked state', () => {
    const loop = make();
    loop.start();
    loop.answered(true);
    vi.advanceTimersByTime(900);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(150);
    expect(sent).toHaveLength(2);
    loop.stop();
  });

  it('reports a timeout when the PC does not answer', () => {
    const loop = make();
    loop.start();
    vi.advanceTimersByTime(9_999);
    expect(timeouts).toBe(0);
    vi.advanceTimersByTime(2);
    expect(timeouts).toBe(1);
    loop.stop();
  });

  it('stops asking and does not report a timeout after stop', () => {
    const loop = make();
    loop.start();
    loop.stop();
    vi.advanceTimersByTime(30_000);
    expect(sent).toHaveLength(1);
    expect(timeouts).toBe(0);
    expect(loop.active).toBe(false);
  });
});

describe('ScreenFrameLoop on a slow path', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A running loop; `soon` answers the request in flight and returns whether the next one left at the normal pace. */
  const setup = (rttMs: () => number | null) => {
    const send = vi.fn();
    const loop = new ScreenFrameLoop({
      send,
      view: () => ({ monitor: 1, width: 1280 }),
      onTimeout: vi.fn(),
      fps: 5,
      slowMs: 1_000,
      rttMs,
    });
    const soon = () => {
      const before = send.mock.calls.length;
      loop.answered();
      vi.advanceTimersByTime(200);
      const left = send.mock.calls.length > before;
      vi.advanceTimersByTime(800);
      return left;
    };
    loop.start();
    return { loop, soon };
  };

  it('slows down while the round trip is high and comes back only when it is low', () => {
    let rtt: number | null = SCREEN_HIGH_RTT_MS;
    const { loop, soon } = setup(() => rtt);
    expect(soon()).toBe(false);
    rtt = SCREEN_NORMAL_RTT_MS + 1;
    expect(soon()).toBe(false);
    rtt = SCREEN_NORMAL_RTT_MS;
    expect(soon()).toBe(true);
    rtt = SCREEN_HIGH_RTT_MS - 1;
    expect(soon()).toBe(true);
    loop.stop();
  });

  it('returns to the normal pace after one peak on a path of about 200 ms', () => {
    let rtt = 320;
    const { loop, soon } = setup(() => rtt);
    expect(soon()).toBe(false);
    rtt = 200;
    expect(soon()).toBe(true);
    loop.stop();
  });
});

describe('ScreenFrameLoop right after a touch or key', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** A running loop at the usual pace whose PC takes `answerMs` to answer; `sent` has the time and the body of each request. */
  const setup = ({ answerMs = 0, rtt = 0 } = {}) => {
    const sent: { at: number; fps: number; reset: boolean }[] = [];
    const startedAt = performance.now();
    const onTimeout = vi.fn();
    const loop = new ScreenFrameLoop({
      send: (text) => {
        const { fps, reset } = JSON.parse(text) as { fps: number; reset: boolean };
        sent.push({ at: performance.now() - startedAt, fps, reset });
        if (answerMs !== Infinity) setTimeout(() => loop.answered(), answerMs);
      },
      view: () => VIEW,
      onTimeout,
      rttMs: () => rtt,
    });
    loop.start();
    const times = () => sent.map(({ at }) => Math.round(at));
    return { loop, sent, times, onTimeout };
  };

  it('asks every 100 ms at 10 per second for 1.5 s, then returns to the usual pace', () => {
    const { loop, sent } = setup();
    vi.advanceTimersByTime(10);
    loop.hurry();
    vi.advanceTimersByTime(1_490);
    expect(sent.slice(1).map(({ at }) => Math.round(at))).toEqual(
      Array.from({ length: 15 }, (_, n) => (n + 1) * 100),
    );
    expect(sent.slice(1).every(({ fps, reset }) => fps === 10 && !reset)).toBe(true);

    const during = sent.length;
    vi.advanceTimersByTime(1_000);
    const after = sent.slice(during);
    // The first one was already set for 100 ms; from there on the gaps are the usual ones.
    expect(after.map(({ fps }) => fps)).toEqual(after.map(() => SCREEN_FPS));
    for (let n = 1; n < after.length; n++) {
      expect(after[n].at - after[n - 1].at).toBeGreaterThanOrEqual(Math.floor(1000 / SCREEN_FPS));
    }
    loop.stop();
  });

  it('counts the 1.5 s from the last call', () => {
    const { loop, sent } = setup();
    loop.hurry();
    vi.advanceTimersByTime(1_000);
    loop.hurry();
    vi.advanceTimersByTime(1_450);
    expect(sent.at(-1)).toMatchObject({ at: 2_400, fps: 10 });
    loop.stop();
  });

  it('moves a waiting request forward, at once when 100 ms have already passed', () => {
    const { loop, times } = setup();
    vi.advanceTimersByTime(120);
    expect(times()).toEqual([0]);
    loop.hurry();
    vi.advanceTimersByTime(0);
    expect(times()).toEqual([0, 120]);
    loop.stop();
  });

  it('does not put off the waiting request when called again and again', () => {
    const { loop, times } = setup();
    for (let n = 0; n < 10; n++) {
      loop.hurry();
      vi.advanceTimersByTime(10);
    }
    expect(times()).toEqual([0, 100]);
    loop.stop();
  });

  it('never has two requests in progress', () => {
    const { loop, times, onTimeout } = setup({ answerMs: Infinity });
    loop.hurry();
    vi.advanceTimersByTime(1_000);
    loop.hurry();
    vi.advanceTimersByTime(1_000);
    expect(times()).toEqual([0]);
    // The deadline of the request in progress stays the same.
    vi.advanceTimersByTime(8_000);
    expect(onTimeout).toHaveBeenCalledOnce();
    loop.stop();
  });

  it('asks as soon as the answer comes on a slow link, and slows down again after it', () => {
    const { loop, sent } = setup({ answerMs: 400, rtt: 400 });
    // A timer of 0 ms takes 1 ms, and the steps add up.
    const times = () => sent.map(({ at }) => Math.round(at / 10) * 10);
    vi.advanceTimersByTime(500);
    expect(times()).toEqual([0]);
    loop.hurry();
    vi.advanceTimersByTime(1_500);
    expect(times()).toEqual([0, 500, 900, 1_300, 1_700]);
    vi.advanceTimersByTime(2_000);
    expect(times().slice(5)).toEqual([2_700, 3_700]);
    loop.stop();
  });

  it('keeps the slow pace that the answer asks for', () => {
    const { loop, times } = setup({ answerMs: Infinity });
    loop.hurry();
    loop.answered(true);
    vi.advanceTimersByTime(999);
    expect(times()).toEqual([0]);
    vi.advanceTimersByTime(1);
    expect(times()).toEqual([0, 1_000]);
    loop.stop();
  });

  it('does not hold back the request for a new view', () => {
    const { loop, times } = setup({ answerMs: Infinity });
    loop.restart();
    loop.answered();
    loop.hurry();
    vi.advanceTimersByTime(0);
    expect(times()).toEqual([0, 0]);
    loop.stop();
  });

  it('ignores the call when stopped', () => {
    const { loop, sent } = setup();
    loop.stop();
    loop.hurry();
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
    loop.start();
    expect(sent.at(-1)?.fps).toBe(SCREEN_FPS);
    loop.stop();
  });
});
