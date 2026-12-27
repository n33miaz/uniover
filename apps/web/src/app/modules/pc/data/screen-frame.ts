/** A rectangle of the image that changed, with its own JPEG. */
export interface ScreenFramePart {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly chunks: ArrayBuffer[];
}

/**
 * Um quadro completo: a sequência do PC, o tamanho da imagem e os pedaços do JPEG. With `parts`, only those rectangles
 * changed since the image named in the request.
 */
export interface ScreenViewerFrame {
  readonly sequence: number;
  readonly width: number;
  readonly height: number;
  readonly wireBytes: number;
  readonly chunks: ArrayBuffer[];
  readonly parts?: readonly ScreenFramePart[];
}

const HEADER_BYTES = 16;
const MAGIC = 0x554f5346; // "UOSF"
const VERSION = 1;
/** Only the rectangles that changed: base and count, then x, y, width, height and size of each, then the JPEGs. */
const BLOCKS_VERSION = 2;
const PARTS_HEADER_BYTES = 4;
const PART_HEADER_BYTES = 12;
const MAX_PARTS = 255;
const MAX_JPEG_BYTES = 8 * 1024 ** 2;
const CHUNK_BYTES = 16 * 1024;
const MAX_CHUNKS = Math.ceil((HEADER_BYTES + MAX_JPEG_BYTES) / CHUNK_BYTES);
const MAX_SIDE = 16_384;
// 8,3 MP acomodam um monitor 8K em retrato após a redução para 1920 px de largura.
const MAX_PIXELS = 1920 * 4320;

export interface ScreenFrameLimits {
  readonly width: number;
  readonly height: number;
}

/** Lê as dimensões do SOF sem copiar o JPEG, mesmo quando um segmento cruza mensagens. */
function jpegDimensions(chunks: ArrayBuffer[], size: number): { width: number; height: number } {
  const views = chunks.map((chunk) => new Uint8Array(chunk));
  let index = 0;
  let offset = 0;
  let remaining = size;
  function advance(bytes: number): void {
    if (bytes > remaining) throw new Error('JPEG truncado');
    remaining -= bytes;
    offset += bytes;
    while (index < views.length && offset >= views[index].length) {
      offset -= views[index++].length;
    }
  }
  function read(): number {
    if (remaining === 0) throw new Error('JPEG truncado');
    const value = views[index][offset];
    advance(1);
    return value;
  }
  const word = () => (read() << 8) | read();

  if (word() !== 0xffd8) throw new Error('JPEG inválido');
  while (remaining > 0) {
    if (read() !== 0xff) break;
    let marker = read();
    while (marker === 0xff) marker = read();
    // SOS, EOI e marcadores sem comprimento não podem anteceder o SOF do quadro.
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xda)) break;
    const length = word();
    if (length < 2 || length - 2 > remaining) throw new Error('segmento JPEG inválido');
    if (marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 11) throw new Error('SOF do JPEG inválido');
      read(); // Precisão de cada amostra.
      const height = word();
      const width = word();
      const components = read();
      if (components === 0 || length !== 8 + 3 * components) {
        throw new Error('SOF do JPEG inválido');
      }
      return { width, height };
    }
    advance(length - 2);
  }
  throw new Error('JPEG sem dimensões');
}

/**
 * Reads the rectangles of a frame over `base`. Throws unless each one fits the image, their pixels together are no more
 * than those of the image (within the limit already), and their JPEGs have their sizes and take every byte that came.
 */
function readParts(
  { chunks, bytes, width, height }: AssembledFrame,
  base: number,
): ScreenFramePart[] {
  if (bytes < PARTS_HEADER_BYTES) throw new Error('retângulos inválidos');
  const body = new Uint8Array(bytes);
  let filled = 0;
  for (const chunk of chunks) {
    body.set(new Uint8Array(chunk), filled);
    filled += chunk.byteLength;
  }
  const view = new DataView(body.buffer);
  if (view.getUint16(0) !== base) throw new Error('base do quadro inválida');
  const count = view.getUint16(2);
  let offset = PARTS_HEADER_BYTES + count * PART_HEADER_BYTES;
  if (count < 1 || count > MAX_PARTS || offset > bytes) throw new Error('retângulos inválidos');
  let pixels = 0;
  const parts: ScreenFramePart[] = [];
  for (let index = 0; index < count; index++) {
    const at = PARTS_HEADER_BYTES + index * PART_HEADER_BYTES;
    const [x, y, w, h] = [0, 2, 4, 6].map((field) => view.getUint16(at + field));
    const size = view.getUint32(at + 8);
    pixels += w * h;
    if (
      w < 1 ||
      h < 1 ||
      x + w > width ||
      y + h > height ||
      pixels > width * height ||
      offset + size > bytes
    ) {
      throw new Error('retângulo inválido');
    }
    const jpeg = body.buffer.slice(offset, offset + size);
    const real = jpegDimensions([jpeg], size);
    if (real.width !== w || real.height !== h) throw new Error('JPEG diverge do retângulo');
    parts.push({ x, y, width: w, height: h, chunks: [jpeg] });
    offset += size;
  }
  if (offset !== bytes) throw new Error('sobra no quadro');
  return parts;
}

interface AssembledFrame extends ScreenViewerFrame {
  readonly version: number;
  readonly bytes: number;
  received: number;
}

/**
 * Monta o quadro binário: 16 bytes de cabeçalho (marca `UOSF`, versão, reservado, largura, altura, sequência, tamanho
 * do JPEG; tudo em big-endian) seguidos do JPEG, partido em mensagens de até 16 KiB. O cabeçalho vem sempre no começo da
 * primeira mensagem; um JPEG puro, sem ele, é recusado.
 */
export class ScreenViewerFrameAssembler {
  private frame: AssembledFrame | null = null;

  /**
   * Devolve o quadro quando o último pedaço chega; lança se os bytes não seguem o protocolo. Only a request that named a
   * `base` may be answered with the blocks that changed.
   */
  push(
    data: ArrayBuffer,
    limits: ScreenFrameLimits | number,
    base?: number,
  ): ScreenViewerFrame | null {
    let body = data;
    if (this.frame === null) {
      if (data.byteLength <= HEADER_BYTES) throw new Error('quadro sem imagem');
      const view = new DataView(data);
      const version = view.getUint8(4);
      const bytes = view.getUint32(12);
      const width = view.getUint16(6);
      const height = view.getUint16(8);
      const maxWidth = typeof limits === 'number' ? limits : limits.width;
      const maxHeight = typeof limits === 'number' ? MAX_SIDE : limits.height;
      if (
        view.getUint32(0) !== MAGIC ||
        (version !== VERSION && (version !== BLOCKS_VERSION || base === undefined)) ||
        bytes < 1 ||
        bytes > MAX_JPEG_BYTES ||
        width < 1 ||
        height < 1 ||
        width > MAX_SIDE ||
        height > MAX_SIDE ||
        width > maxWidth ||
        height > maxHeight ||
        width * height > MAX_PIXELS
      ) {
        throw new Error('cabeçalho de quadro inválido');
      }
      this.frame = {
        sequence: view.getUint16(10),
        width,
        height,
        wireBytes: bytes + HEADER_BYTES,
        chunks: [],
        version,
        bytes,
        received: 0,
      };
      body = data.slice(HEADER_BYTES);
    }
    const frame = this.frame;
    if (
      body.byteLength === 0 ||
      frame.chunks.length >= MAX_CHUNKS ||
      frame.received + body.byteLength > frame.bytes
    ) {
      this.frame = null;
      throw new Error('pedaço de quadro inválido');
    }
    frame.chunks.push(body);
    frame.received += body.byteLength;
    if (frame.received < frame.bytes) return null;
    this.frame = null;
    const { sequence, width, height, wireBytes, chunks } = frame;
    if (frame.version === BLOCKS_VERSION && base !== undefined) {
      return { sequence, width, height, wireBytes, chunks, parts: readParts(frame, base) };
    }
    const jpeg = jpegDimensions(chunks, frame.bytes);
    if (jpeg.width !== width || jpeg.height !== height) {
      throw new Error('JPEG diverge do cabeçalho');
    }
    return { sequence, width, height, wireBytes, chunks };
  }
}
