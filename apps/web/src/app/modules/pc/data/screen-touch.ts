import type { PadTimers } from '../input/pad-gesture';
import {
  classifyTwoFingers,
  DEFAULT_PINCH,
  type PinchConfig,
  type TwoFingerIntent,
} from '../input/pinch';
import type { ScreenMonitor } from './screen-viewer';

/** O PC declara isto quando entende o toque na imagem da tela (`pc.tap.v1` e `pc.pointer.abs.v1`). */
export const PC_ABS_CAPABILITY = 'pc.abs.v1';

/** O maior `u` ou `v` do contrato: a última linha ou coluna de pixels do monitor. */
export const RELATIVE_MAX = 65_535;

/** Um ponto em pixels do quadro mostrado na tela do celular (origem no canto de cima à esquerda). */
export interface TouchPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * O que vai ao PC: o monitor, a posição relativa nele, o tamanho dele que o app viu em `s.mon` e a impressão do arranjo daquele
 * mesmo `s.mon` (`l`), com a qual o PC recusa o toque num arranjo que mudou.
 */
export interface TapTarget {
  readonly m: number;
  readonly l: number;
  readonly u: number;
  readonly v: number;
  readonly w: number;
  readonly h: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * A posição do dedo sobre a imagem como `(m, u, v)`. `point` está em pixels do quadro mostrado (`box`), já sem o zoom
 * local; fora do quadro vale a borda. Ponto ou quadro sem sentido (NaN, tamanho zero) não vira alvo: o toque não sai.
 * `monitor` e `layout` são os do quadro PINTADO (o que a pessoa vê), não os do monitor selecionado.
 */
export function tapTarget(
  monitor: ScreenMonitor,
  layout: number,
  point: TouchPoint,
  box: { readonly width: number; readonly height: number },
): TapTarget | null {
  if (
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !(box.width > 0) ||
    !(box.height > 0)
  ) {
    return null;
  }
  return {
    m: monitor.id,
    l: layout,
    u: Math.round(clamp(point.x / box.width, 0, 1) * RELATIVE_MAX),
    v: Math.round(clamp(point.y / box.height, 0, 1) * RELATIVE_MAX),
    w: monitor.width,
    h: monitor.height,
  };
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 4;

/** A rectangle in pixels of the screen area. */
export interface ViewRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface ImageViewConfig {
  /** How much of the image (px, on each axis) always stays inside the frame, so it can be grabbed again. */
  readonly keepVisiblePx: number;
}

export const DEFAULT_IMAGE_VIEW: ImageViewConfig = { keepVisiblePx: 80 };

/**
 * O zoom e o deslocamento locais da imagem: só mudam como a imagem é mostrada, nada vai ao PC. `toImage` leva um ponto da
 * tela de volta ao ponto da imagem inteira, que é o que o toque manda.
 *
 * The origin is the top left corner of the image at rest (zoom 1, not moved). `frame` is the window it moves in, seen from
 * that corner: larger than the image when there is an empty part around it.
 */
export class ImageView {
  scale = MIN_ZOOM;
  panX = 0;
  panY = 0;
  /** Where the person left the image: a frame that shrinks holds it inside, and one that grows back gives the place back. */
  private wantedX = 0;
  private wantedY = 0;
  private frame: ViewRect;

  constructor(
    private width: number,
    private height: number,
    private readonly config: ImageViewConfig = DEFAULT_IMAGE_VIEW,
  ) {
    this.frame = { left: 0, top: 0, width, height };
  }

  /** O tamanho da imagem em repouso que o zoom e o deslocamento de agora supõem. */
  get size(): { readonly width: number; readonly height: number } {
    return { width: this.width, height: this.height };
  }

  /** The image is not where it rests: zoomed, moved or both. */
  get changed(): boolean {
    return this.scale !== MIN_ZOOM || this.panX !== 0 || this.panY !== 0;
  }

  /** Whether the image at rest and the frame still have these measures. */
  fits(width: number, height: number, frame: ViewRect): boolean {
    return (
      this.width === width &&
      this.height === height &&
      this.frame.left === frame.left &&
      this.frame.top === frame.top &&
      this.frame.width === frame.width &&
      this.frame.height === frame.height
    );
  }

  /**
   * A imagem ou o quadro mudou de tamanho: o deslocamento acompanha o tamanho da imagem e é limitado ao novo quadro. Devolve
   * se o deslocamento mudou (quem mostra a imagem tem de aplicar a transformação nova antes de mapear outro toque).
   */
  resize(
    width: number,
    height: number,
    frame: ViewRect = { left: 0, top: 0, width, height },
  ): boolean {
    const { panX, panY } = this;
    this.wantedX *= width / this.width;
    this.wantedY *= height / this.height;
    this.width = width;
    this.height = height;
    this.frame = frame;
    this.limit();
    return panX !== this.panX || panY !== this.panY;
  }

  reset(): void {
    this.scale = MIN_ZOOM;
    this.place(0, 0);
  }

  /**
   * `factor` multiplica o zoom em torno do centro ANTERIOR dos dedos (`center` menos `dx`/`dy`, o ponto que estava sob eles) e
   * `dx`/`dy` levam esse ponto junto com os dedos até `center`: o pedaço da imagem que estava entre os dedos continua entre eles.
   */
  pinch(factor: number, center: TouchPoint, dx: number, dy: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const next = clamp(this.scale * factor, MIN_ZOOM, MAX_ZOOM);
    const ratio = next / this.scale;
    this.scale = next;
    this.place(
      center.x - (center.x - dx - this.panX) * ratio,
      center.y - (center.y - dy - this.panY) * ratio,
    );
  }

  /** Moves the image with the finger, at any zoom. */
  move(dx: number, dy: number): void {
    this.place(this.panX + dx, this.panY + dy);
  }

  toImage(point: TouchPoint): TouchPoint {
    return { x: (point.x - this.panX) / this.scale, y: (point.y - this.panY) / this.scale };
  }

  /** Whether the point is over the image, and not over the empty part of the frame. */
  contains(point: TouchPoint): boolean {
    const { x, y } = this.toImage(point);
    return x >= 0 && x <= this.width && y >= 0 && y <= this.height;
  }

  private place(x: number, y: number): void {
    this.wantedX = x;
    this.wantedY = y;
    this.limit();
    this.wantedX = this.panX;
    this.wantedY = this.panY;
  }

  /** The image goes anywhere in the frame, and past its edges as long as `keepVisiblePx` of it stays inside. */
  private limit(): void {
    const { left, top, width, height } = this.frame;
    this.panX = this.hold(this.wantedX, this.width * this.scale, left, width);
    this.panY = this.hold(this.wantedY, this.height * this.scale, top, height);
  }

  private hold(wanted: number, image: number, start: number, length: number): number {
    const keep = Math.min(this.config.keepVisiblePx, image, length);
    return clamp(wanted, start + keep - image, start + length - keep);
  }
}

export type TouchButton = 'LEFT' | 'RIGHT';
export type TouchAction = 'CLICK' | 'DOUBLE' | 'DOWN' | 'UP';

export interface ScreenTouchHandlers {
  /** Um clique no ponto (ou o aperto e a soltura do arrasto: `DOWN` e `UP`). */
  tap(button: TouchButton, action: TouchAction, at: TouchPoint): void;
  /** O dedo que arrasta andou: a posição absoluta nova. */
  drag(at: TouchPoint): void;
  /** Dois dedos que se abrem ou fecham: zoom e deslocamento da imagem. */
  pinch(factor: number, center: TouchPoint, dx: number, dy: number): void;
  /** The gesture that called `pinch` is over (a finger left or it was cancelled). */
  pinchEnd(): void;
  /** Two quick taps on the empty part of the frame. */
  emptyDouble(): void;
  /** One finger that landed on the empty part of the frame moves the image. */
  pan(dx: number, dy: number): void;
  /** Dois dedos andando juntos: o deslocamento do centro, em pixels do quadro. */
  scroll(dx: number, dy: number): void;
}

export interface ScreenTouchConfig {
  /** Quanto o dedo pode andar (px) e ainda ser um toque parado. */
  readonly slopPx: number;
  /** Um toque só vale como clique se durar menos que isto (ms). */
  readonly tapMaxMs: number;
  /** Um dedo parado por tanto tempo (ms) é o clique direito. */
  readonly longPressMs: number;
  /** Até quanto tempo (ms) depois de um toque o seguinte é o segundo do toque duplo. */
  readonly doubleTapMs: number;
  /** O segundo toque precisa pousar a menos que isto (px) do primeiro. */
  readonly doubleTapRadiusPx: number;
  /** No segundo toque, o dedo parado por tanto tempo (ms) já aperta o botão (arrasto). */
  readonly dragHoldMs: number;
  /** Como decidir se dois dedos rolam (andam juntos) ou dão zoom (se abrem ou fecham). */
  readonly twoFingers: PinchConfig;
}

export const DEFAULT_SCREEN_TOUCH: ScreenTouchConfig = {
  slopPx: 10,
  tapMaxMs: 260,
  longPressMs: 450,
  doubleTapMs: 280,
  doubleTapRadiusPx: 36,
  dragHoldMs: 180,
  twoFingers: DEFAULT_PINCH,
};

const SYSTEM_TIMERS: PadTimers = {
  set: (handler, ms) => globalThis.setTimeout(handler, ms),
  clear: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

type Phase =
  | 'idle'
  /** Um dedo no primeiro toque: pode virar clique, clique direito ou nada. */
  | 'first'
  /** Um dedo no segundo toque: pode virar clique duplo ou arrasto. */
  | 'second'
  | 'dragging'
  /** One finger that landed on the empty part: it moves the image and never clicks. */
  | 'pan'
  /** O toque já fez o que tinha de fazer (clique direito) ou foi cancelado: espera os dedos saírem. */
  | 'spent'
  | 'multi';

/**
 * Os gestos na imagem da tela do PC (seção "controle por toque"), sem tocar no DOM (testa-se com números):
 *  - toque: clique esquerdo ali (sai depois da espera do toque duplo, para não virar clique e clique duplo);
 *  - toque longo parado: clique direito;
 *  - dois toques seguidos: clique duplo;
 *  - segundo toque que fica ou anda: arrasto (`DOWN`, posições, `UP`);
 *  - dois dedos: um toque curto e parado é o clique direito entre eles, andar juntos rola o PC e abrir ou fechar dá zoom (o
 *    resto desse gesto também leva a imagem com os dedos);
 *  - on the empty part of the frame: one finger moves the image, two fingers with at least one of them there move and zoom
 *    it, and two quick taps call `emptyDouble`. Nothing of it reaches the PC.
 * O botão nunca fica preso: o gesto que acaba (dedo que sai, cancelado, outro dedo que pousa) solta o que apertou.
 */
export class ScreenTouch {
  private readonly fingers = new Map<number, TouchPoint>();
  private phase: Phase = 'idle';
  private origin: TouchPoint = { x: 0, y: 0 };
  private last: TouchPoint = { x: 0, y: 0 };
  private startedAt = 0;
  private timer: unknown = null;
  /** O primeiro toque que espera para saber se vira clique duplo. */
  private pending: { at: TouchPoint; time: number; timer: unknown } | null = null;
  private center: TouchPoint | null = null;
  private spread = 0;
  private intent: TwoFingerIntent = 'undecided';
  /** A finger of this gesture landed on the empty part: the gesture belongs to the image. */
  private fromEmpty = false;
  /** The distance between the fingers changed by more than a tremor: from here on the gesture also zooms. */
  private zooming = false;
  /** A finger already reported a move in this two-finger gesture. */
  private heard = false;
  /** Where a two-finger tap clicks, while the gesture can still be one, and where each of its fingers landed. */
  private twoTap: { at: TouchPoint; landed: ReadonlyMap<number, TouchPoint> } | null = null;
  /** When the last tap on the empty part ended (ms); the next one in time and place makes the pair. */
  private emptyTap: { at: TouchPoint; time: number } | null = null;

  constructor(
    private readonly handlers: ScreenTouchHandlers,
    private readonly config: ScreenTouchConfig = DEFAULT_SCREEN_TOUCH,
    private readonly timers: PadTimers = SYSTEM_TIMERS,
  ) {}

  get dragging(): boolean {
    return this.phase === 'dragging';
  }

  get active(): boolean {
    return this.fingers.size > 0;
  }

  /** `onImage`: the finger landed on the image, and not on the empty part of the frame. */
  down(id: number, x: number, y: number, timeMs: number, onImage = true): void {
    if (this.fingers.has(id)) return;
    const at = { x, y };
    if (this.fingers.size === 0) {
      this.origin = at;
      this.last = at;
      this.startedAt = timeMs;
      this.fromEmpty = !onImage;
      if (!onImage) {
        // The tap that waited leaves now, before the image moves under it.
        this.flush();
        const tap = this.emptyTap;
        if (tap && !(this.near(tap.at, at) && timeMs - tap.time <= this.config.doubleTapMs))
          this.emptyTap = null;
        this.phase = 'pan';
        this.fingers.set(id, at);
        return;
      }
      this.emptyTap = null;
      const first = this.pending;
      if (first && this.near(first.at, at) && timeMs - first.time <= this.config.doubleTapMs) {
        this.timers.clear(first.timer);
        this.pending = null;
        this.phase = 'second';
        this.hold(this.config.dragHoldMs, () => this.startDrag());
      } else {
        this.flush();
        this.phase = 'first';
        this.hold(this.config.longPressMs, () => this.longPress());
      }
      this.fingers.set(id, at);
      return;
    }
    this.fingers.set(id, at);
    if (!onImage) this.fromEmpty = true;
    if (this.fingers.size === 2) this.beginMulti();
    else this.twoTap = null;
  }

  move(id: number, x: number, y: number): void {
    if (!this.fingers.has(id)) return;
    const at = { x, y };
    const before = this.last;
    this.fingers.set(id, at);
    this.checkTwoTap(id, at);
    if (this.phase === 'pan') {
      // Until the finger leaves the slop the reference stays where it landed: the image then follows the whole way.
      if (before === this.origin && !this.far(at)) return;
      this.last = at;
      this.handlers.pan(at.x - before.x, at.y - before.y);
      return;
    }
    if (this.fingers.size === 1) this.last = at;
    switch (this.phase) {
      case 'multi':
        this.moveMulti();
        this.heard = true;
        return;
      case 'dragging':
        this.last = at;
        this.handlers.drag(at);
        return;
      case 'second':
        if (this.far(at)) this.startDrag();
        return;
      case 'first':
        // Andou: não é um toque parado (nem clique, nem clique direito).
        if (this.far(at)) {
          this.cancelTimer();
          this.phase = 'spent';
        }
        return;
      default:
        return;
    }
  }

  up(id: number, timeMs: number): void {
    const finger = this.fingers.get(id);
    if (!finger) return;
    // A finger that leaves has nothing more to report: a gesture still undecided is judged with what it has.
    if (this.phase === 'multi' && this.intent === 'undecided') this.moveMulti();
    this.fingers.delete(id);
    switch (this.phase) {
      case 'first':
        this.cancelTimer();
        if (timeMs - this.startedAt <= this.config.tapMaxMs) this.waitDouble(finger, timeMs);
        this.phase = 'idle';
        break;
      case 'second':
        this.cancelTimer();
        this.phase = 'idle';
        if (timeMs - this.startedAt <= this.config.tapMaxMs) {
          this.handlers.tap('LEFT', 'DOUBLE', finger);
        } else {
          // Segurou e soltou sem andar: o botão já foi apertado pelo tempo (`startDrag`), então não chega aqui.
          this.handlers.tap('LEFT', 'CLICK', finger);
        }
        break;
      case 'dragging':
        this.phase = 'idle';
        this.handlers.tap('LEFT', 'UP', finger);
        break;
      case 'multi':
        if (this.fingers.size < 2) this.endMulti();
        return;
      case 'pan':
        this.endPan(finger, timeMs);
        break;
      case 'spent':
        if (this.fingers.size === 0) this.endTwoTap(timeMs);
        this.phase = 'idle';
        break;
      default:
        break;
    }
    if (this.fingers.size === 0) this.phase = 'idle';
  }

  /** O sistema tomou o gesto (ou a tela fechou): solta o que estiver apertado e esquece os dedos. */
  cancel(): void {
    this.cancelTimer();
    this.flushPending(false);
    if (this.phase === 'dragging') this.handlers.tap('LEFT', 'UP', this.last);
    if (this.phase === 'multi') this.endMulti();
    this.fingers.clear();
    this.phase = 'idle';
    this.twoTap = null;
    this.emptyTap = null;
  }

  /** Esquece o toque que esperava o segundo (a tela mudou: um clique atrasado cairia no lugar errado). */
  discardPending(): void {
    this.flushPending(false);
  }

  private waitDouble(at: TouchPoint, time: number): void {
    const timer = this.timers.set(() => {
      const first = this.pending;
      this.pending = null;
      if (first) this.handlers.tap('LEFT', 'CLICK', first.at);
    }, this.config.doubleTapMs);
    this.pending = { at, time, timer };
  }

  /** Um novo toque longe do primeiro: o primeiro sai agora como clique. */
  private flush(): void {
    this.flushPending(true);
  }

  private flushPending(send: boolean): void {
    const first = this.pending;
    if (!first) return;
    this.timers.clear(first.timer);
    this.pending = null;
    if (send) this.handlers.tap('LEFT', 'CLICK', first.at);
  }

  private longPress(): void {
    this.timer = null;
    if (this.phase !== 'first' || this.fingers.size !== 1) return;
    this.phase = 'spent';
    this.handlers.tap('RIGHT', 'CLICK', this.origin);
  }

  private startDrag(): void {
    // Vem do tempo (segurou) ou do dedo que andou: neste caso o tempo de segurar ainda está armado e tem de ser cancelado já,
    // senão ele dispara no próximo toque duplo e o transforma em DOWN/UP.
    this.cancelTimer();
    if (this.phase !== 'second' || this.fingers.size !== 1) return;
    this.phase = 'dragging';
    this.handlers.tap('LEFT', 'DOWN', this.origin);
    if (this.last !== this.origin) this.handlers.drag(this.last);
  }

  private hold(ms: number, run: () => void): void {
    this.cancelTimer();
    this.timer = this.timers.set(run, ms);
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    this.timers.clear(this.timer);
    this.timer = null;
  }

  private far(at: TouchPoint): boolean {
    return Math.hypot(at.x - this.origin.x, at.y - this.origin.y) > this.config.slopPx;
  }

  private near(a: TouchPoint, b: TouchPoint): boolean {
    return Math.hypot(a.x - b.x, a.y - b.y) <= this.config.doubleTapRadiusPx;
  }

  /** A finger that left the slop around where it landed: the two-finger gesture is not a tap any more. */
  private checkTwoTap(id: number, at: TouchPoint): void {
    const landed = this.twoTap?.landed.get(id);
    if (landed && Math.hypot(at.x - landed.x, at.y - landed.y) > this.config.slopPx)
      this.twoTap = null;
  }

  private endTwoTap(timeMs: number): void {
    const tap = this.twoTap;
    this.twoTap = null;
    if (tap && timeMs - this.startedAt <= this.config.tapMaxMs)
      this.handlers.tap('RIGHT', 'CLICK', tap.at);
  }

  private endPan(at: TouchPoint, timeMs: number): void {
    const tapped = this.last === this.origin && timeMs - this.startedAt <= this.config.tapMaxMs;
    const second = this.emptyTap !== null;
    this.emptyTap = tapped && !second ? { at, time: timeMs } : null;
    if (tapped && second) this.handlers.emptyDouble();
  }

  private beginMulti(): void {
    const still = this.phase === 'first' || this.phase === 'second';
    this.emptyTap = null;
    this.cancelTimer();
    this.flushPending(false);
    // Um segundo dedo no meio do arrasto solta o botão antes de virar zoom: nada fica apertado.
    if (this.phase === 'dragging') this.handlers.tap('LEFT', 'UP', this.last);
    this.phase = 'multi';
    const [a, b] = [...this.fingers.values()];
    this.center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.spread = Math.hypot(a.x - b.x, a.y - b.y);
    this.intent = this.fromEmpty ? 'pinch' : 'undecided';
    this.twoTap =
      still && !this.fromEmpty ? { at: this.center, landed: new Map(this.fingers) } : null;
    this.zooming = false;
    this.heard = false;
  }

  private moveMulti(): void {
    if (this.fingers.size < 2 || !this.center) return;
    const [a, b] = [...this.fingers.values()];
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const spread = Math.hypot(a.x - b.x, a.y - b.y);
    const dx = center.x - this.center.x;
    const dy = center.y - this.center.y;
    if (this.intent === 'undecided') {
      // Até decidir, o centro e a distância de quando os dedos pousaram ficam como referência: a decisão usa o gesto inteiro.
      this.intent = classifyTwoFingers(
        spread - this.spread,
        Math.hypot(dx, dy),
        this.config.slopPx,
        this.config.twoFingers,
      );
      // The first report moves one finger only, and fingers that walk together then look like a pinch. The next report
      // settles it: from the other finger, or from the same one while the other stays still.
      if (this.intent === 'pinch' && !this.heard) this.intent = 'undecided';
      if (this.intent === 'undecided') return;
      this.twoTap = null;
    }
    if (this.intent === 'scroll') {
      this.handlers.scroll(dx, dy);
    } else {
      // Fingers that walk together never keep the exact distance: until it really changes, the image only moves.
      if (Math.abs(spread - this.spread) >= this.config.twoFingers.startPx) this.zooming = true;
      const factor = this.zooming && this.spread > 0 ? spread / this.spread : 1;
      this.handlers.pinch(factor, center, dx, dy);
    }
    this.center = center;
    if (this.zooming) this.spread = spread;
  }

  private endMulti(): void {
    this.center = null;
    // O que restou do gesto de dois dedos não vira toque nem arrasto: espera todos os dedos saírem.
    this.phase = this.fingers.size === 0 ? 'idle' : 'spent';
    if (this.intent === 'pinch') this.handlers.pinchEnd();
  }
}
