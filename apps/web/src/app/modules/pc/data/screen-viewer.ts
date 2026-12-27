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

export {
  ScreenViewerFrameAssembler,
  type ScreenFrameLimits,
  type ScreenFramePart,
  type ScreenViewerFrame,
} from './screen-frame';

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
