/** Um monitor do PC, em pixels físicos, como ele o anuncia em `s.mon`. O `id` é estável durante a sessão. */
export interface ScreenMonitor {
  readonly id: number;
  readonly primary: boolean;
  readonly width: number;
  readonly height: number;
  /** Coordenada X da origem no desktop virtual (pixels físicos). Opcional para manter compatibilidade. */
  readonly x?: number;
  /** Coordenada Y da origem no desktop virtual (pixels físicos). Opcional para manter compatibilidade. */
  readonly y?: number;
}

/** `stopped`: o dono encerrou o compartilhamento no ícone do PC; o PC fecha a sessão logo depois do aviso. */
export type ScreenViewState = 'ok' | 'locked' | 'elevated' | 'stopped';

export interface ScreenFrameStats {
  readonly bytes: number;
  readonly cpu: number | null;
  readonly privateMB: number;
}

/** A posição do cursor, em pixels do monitor. */
export interface ScreenCursor {
  readonly x: number;
  readonly y: number;
}

export type ScreenViewerMessage =
  | {
      readonly k: 's.mon';
      readonly monitors: readonly ScreenMonitor[];
      /**
       * A impressão do arranjo inteiro (CRC-32 dos monitores), que o toque na imagem devolve ao PC (`l`) para ele recusar o
       * toque num arranjo que mudou. Um PC anterior ao toque não a manda: `null`, e o toque não sai.
       */
      readonly layout: number | null;
    }
  | { readonly k: 's.same'; readonly crc: number }
  | { readonly k: 's.cur'; readonly cursor: ScreenCursor }
  | { readonly k: 's.state'; readonly state: ScreenViewState }
  | ({ readonly k: 's.stat' } & ScreenFrameStats);

const MAX_COORD = 100_000;
const MAX_MONITORS = 16;
const MAX_MONITOR_ID = 0x7fff_ffff;

function whole(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

const MONITOR_LIST_KEYS = new Set(['k', 'monitors', 'layout']);
const SAME_KEYS = new Set(['k', 'crc']);
const CURSOR_KEYS = new Set(['k', 'x', 'y']);
const STATE_KEYS = new Set(['k', 'state']);
const STAT_KEYS = new Set(['k', 'bytes', 'cpu', 'privateMB']);
const MONITOR_KEYS = new Set(['id', 'primary', 'width', 'height', 'x', 'y', 'left', 'top']);

/** O contrato não admite chaves além das declaradas. */
function onlyKnownKeys(value: Record<string, unknown>, known: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => known.has(key));
}

/** Lê uma mensagem de texto do canal `screen`. Lança se ela não segue o protocolo. */
export function parseViewerMessage(text: string): ScreenViewerMessage {
  const data = JSON.parse(text) as Record<string, unknown> | null;
  switch (data?.['k']) {
    case 's.mon': {
      if (!onlyKnownKeys(data, MONITOR_LIST_KEYS)) throw new Error('mensagem inválida');
      const list = data['monitors'];
      if (!Array.isArray(list) || list.length < 1 || list.length > MAX_MONITORS) {
        throw new Error('monitores inválidos');
      }
      const monitors: ScreenMonitor[] = [];
      for (const item of list as unknown[]) {
        const entry = (typeof item === 'object' && item !== null ? item : {}) as Record<
          string,
          unknown
        >;
        const { id, width, height, primary } = entry;
        if (
          !whole(id, 0, MAX_MONITOR_ID) ||
          !whole(width, 1, MAX_COORD) ||
          !whole(height, 1, MAX_COORD) ||
          typeof primary !== 'boolean' ||
          !onlyKnownKeys(entry, MONITOR_KEYS) ||
          monitors.some((known) => known.id === id)
        ) {
          throw new Error('monitor inválido');
        }

        let x: number | undefined;
        if (entry['x'] !== undefined) {
          if (!whole(entry['x'], -MAX_COORD, MAX_COORD)) {
            throw new Error('monitor inválido');
          }
          x = entry['x'];
        }
        if (entry['left'] !== undefined) {
          if (!whole(entry['left'], -MAX_COORD, MAX_COORD)) throw new Error('monitor inválido');
        }
        if (entry['x'] === undefined && entry['left'] !== undefined) {
          x = entry['left'];
        }

        let y: number | undefined;
        if (entry['y'] !== undefined) {
          if (!whole(entry['y'], -MAX_COORD, MAX_COORD)) {
            throw new Error('monitor inválido');
          }
          y = entry['y'];
        }
        if (entry['top'] !== undefined) {
          if (!whole(entry['top'], -MAX_COORD, MAX_COORD)) throw new Error('monitor inválido');
        }
        if (entry['y'] === undefined && entry['top'] !== undefined) {
          y = entry['top'];
        }

        monitors.push({
          id,
          primary,
          width,
          height,
          ...(x !== undefined ? { x } : {}),
          ...(y !== undefined ? { y } : {}),
        });
      }
      // `layout` omitido (PC anterior ao toque) e `null` valem o mesmo: sem impressão do arranjo.
      const layout = data['layout'];
      if (layout !== undefined && layout !== null && !whole(layout, 0, 0xffff_ffff)) {
        throw new Error('arranjo inválido');
      }
      return { k: 's.mon', monitors, layout: layout ?? null };
    }
    case 's.same':
      if (!onlyKnownKeys(data, SAME_KEYS)) throw new Error('mensagem inválida');
      if (!whole(data['crc'], 0, 0xffff_ffff)) throw new Error('quadro igual inválido');
      return { k: 's.same', crc: data['crc'] };
    case 's.cur': {
      if (!onlyKnownKeys(data, CURSOR_KEYS)) throw new Error('mensagem inválida');
      const { x, y } = data;
      if (!whole(x, -MAX_COORD, MAX_COORD) || !whole(y, -MAX_COORD, MAX_COORD)) {
        throw new Error('cursor inválido');
      }
      return { k: 's.cur', cursor: { x, y } };
    }
    case 's.state':
      if (!onlyKnownKeys(data, STATE_KEYS)) throw new Error('mensagem inválida');
      if (
        data['state'] !== 'ok' &&
        data['state'] !== 'locked' &&
        data['state'] !== 'elevated' &&
        data['state'] !== 'stopped'
      ) {
        throw new Error('estado de tela inválido');
      }
      return { k: 's.state', state: data['state'] };
    case 's.stat': {
      if (!onlyKnownKeys(data, STAT_KEYS)) throw new Error('mensagem inválida');
      const { bytes, cpu, privateMB } = data;
      if (
        !whole(bytes, 0, Number.MAX_SAFE_INTEGER) ||
        (cpu !== null && (typeof cpu !== 'number' || !Number.isFinite(cpu) || cpu < 0)) ||
        typeof privateMB !== 'number' ||
        !Number.isFinite(privateMB) ||
        privateMB < 0
      ) {
        throw new Error('medição de quadro inválida');
      }
      return { k: 's.stat', bytes, cpu, privateMB };
    }
    default:
      throw new Error('mensagem de tela desconhecida');
  }
}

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

/** O que o quadro pedido deve mostrar: o monitor e a largura máxima da imagem, que o PC reduz do monitor inteiro. */
export interface ScreenViewRequest {
  readonly monitor: number;
  readonly width: number;
  /** The image on show, for a PC that sends only what changed since it. */
  readonly base?: number;
}

export interface ScreenFrameLoopOptions {
  /** Manda o texto ao canal. */
  readonly send: (text: string) => void;
  /** O pedido de agora, ou `null` enquanto o PC não disse o tamanho do monitor. `reset`: the image starts over, with no base. */
  readonly view: (reset: boolean) => ScreenViewRequest | null;
  /** O PC não respondeu a tempo: quem chama encerra a sessão. */
  readonly onTimeout: () => void;
  /** Quadros por segundo no máximo (1 a 10). */
  readonly fps?: number;
  readonly timeoutMs?: number;
  /** Espera entre pedidos enquanto a tela está bloqueada. */
  readonly slowMs?: number;
  /** The round trip to the PC now (ms), or `null` when unknown: while high, the requests go at the slow pace. */
  readonly rttMs?: () => number | null;
}

export const SCREEN_FPS = 6;
const SCREEN_TIMEOUT_MS = 10_000;
const SCREEN_SLOW_MS = 1_000;
/** A round trip this long or more slows the requests; only one this short or less brings the normal pace back. */
export const SCREEN_HIGH_RTT_MS = 300;
export const SCREEN_NORMAL_RTT_MS = 250;
/** Right after a touch or key: the most the contract takes (`fps` of `pc.screen.get.v1`), for this long after the last one. */
const SCREEN_HURRY_FPS = 10;
const SCREEN_HURRY_MS = 1_500;

/**
 * O laço da foto ao vivo: um `s.get` por vez. O próximo só sai depois que o anterior foi respondido (e desenhado),
 * respeitando o intervalo mínimo entre pedidos, então nada se acumula no PC nem na rede. Parado (`stop`), não pede nada.
 * O PC não numera as respostas: a que chega (quadro ou `s.same`) responde ao único pedido em andamento.
 */
export class ScreenFrameLoop {
  private readonly fps: number;
  private readonly timeoutMs: number;
  private readonly slowMs: number;
  private pending = false;
  private refresh = false;
  private reset = true;
  private highRtt = false;
  private lastAt = Number.NEGATIVE_INFINITY;
  /** When the request that waits is due. */
  private dueAt = Number.NEGATIVE_INFINITY;
  private hurryUntil = Number.NEGATIVE_INFINITY;
  private running = false;
  private wait: ReturnType<typeof setTimeout> | undefined;
  private watchdog: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: ScreenFrameLoopOptions) {
    this.fps = options.fps ?? SCREEN_FPS;
    this.timeoutMs = options.timeoutMs ?? SCREEN_TIMEOUT_MS;
    this.slowMs = options.slowMs ?? SCREEN_SLOW_MS;
  }

  get active(): boolean {
    return this.running;
  }

  /** Liga o laço e pede o primeiro quadro; com ele já ligado, só pede se nada estiver em andamento. */
  start(): void {
    if (!this.running) this.reset = true;
    this.running = true;
    this.request();
  }

  stop(): void {
    this.running = false;
    this.pending = false;
    this.hurryUntil = Number.NEGATIVE_INFINITY;
    this.refresh = false;
    clearTimeout(this.wait);
    clearTimeout(this.watchdog);
  }

  /**
   * O recorte mudou (outro monitor ou outro tamanho): o próximo pedido leva o recorte novo e recomeça o quadro
   * (`reset`). O pedido em andamento continua até a resposta chegar, para o PC nunca ter dois ao mesmo tempo; sem nenhum
   * em andamento, pede já. Com `lost`, o PC descartou o pedido em andamento (o monitor pedido sumiu) e nunca vai
   * responder: ele é dado como perdido e o pedido novo sai já.
   */
  restart(lost = false): void {
    if (!this.running) return;
    this.reset = true;
    if (lost && this.pending) {
      this.pending = false;
      this.refresh = false;
      clearTimeout(this.watchdog);
    }
    if (this.pending) {
      this.refresh = true;
      return;
    }
    clearTimeout(this.wait);
    this.request();
  }

  /**
   * O PC respondeu ao pedido em andamento (quadro desenhado ou `s.same`). `slow` espaça o próximo pedido (a tela
   * bloqueada responde só com o estado).
   */
  answered(slow = false): boolean {
    if (!this.running || !this.pending) return false;
    this.pending = false;
    clearTimeout(this.watchdog);
    const rtt = this.options.rttMs?.() ?? null;
    if (rtt !== null && rtt >= SCREEN_HIGH_RTT_MS) this.highRtt = true;
    else if (rtt === null || rtt <= SCREEN_NORMAL_RTT_MS) this.highRtt = false;
    const slowed = slow || (this.highRtt && !this.hurried);
    const gap = this.refresh ? 0 : slowed ? this.slowMs : 1000 / this.pace;
    this.refresh = false;
    this.schedule(this.lastAt + gap);
    return true;
  }

  /**
   * Something that may change the image went to the PC: for a moment the requests go at the fastest pace, also on a slow
   * path, and the one that only waits for its time is moved forward. The one in progress, if any, goes on as it is.
   */
  hurry(): void {
    if (!this.running) return;
    this.hurryUntil = performance.now() + SCREEN_HURRY_MS;
    if (!this.pending && this.hurried) {
      this.schedule(Math.min(this.dueAt, this.lastAt + 1000 / this.pace));
    }
  }

  private get hurried(): boolean {
    return performance.now() < this.hurryUntil;
  }

  /** Requests per second now. */
  private get pace(): number {
    return this.hurried ? SCREEN_HURRY_FPS : this.fps;
  }

  private schedule(at: number): void {
    this.dueAt = at;
    clearTimeout(this.wait);
    this.wait = setTimeout(() => this.request(), Math.max(0, at - performance.now()));
  }

  private request(): void {
    if (!this.running || this.pending) return;
    const reset = this.reset;
    const view = this.options.view(reset);
    if (view === null) return;
    this.reset = false;
    this.pending = true;
    this.lastAt = performance.now();
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => this.options.onTimeout(), this.timeoutMs);
    try {
      this.options.send(
        JSON.stringify({
          k: 's.get',
          monitor: view.monitor,
          width: view.width,
          fps: this.pace,
          marker: 0,
          reset,
          base: view.base,
        }),
      );
    } catch {
      this.options.onTimeout();
    }
  }
}
