import { HttpErrorResponse } from '@angular/common/http';
import { computed, signal } from '@angular/core';
import { DirectChannel, DirectNotSent } from '../../../core/direct/direct-channel';
import { pcFailureOf } from '../data/pc-failure';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import { ImageView, MIN_ZOOM, type TouchPoint, type ViewRect } from '../data/screen-image-view';
import { DEFAULT_SCREEN_TOUCH, ScreenTouch, tapTarget } from '../data/screen-touch';
import type { ScreenFrameView } from '../data/screen-connection-state';
import { PadGesture } from './pad-gesture';
import type { PcSwitchAway } from './switch-away';

interface ScreenInputOptions {
  readonly access: PcScreenAccess;
  readonly store: PcStore;
  readonly direct: DirectChannel;
  /** The image at rest: the touch is measured from its top left corner. */
  readonly stage: () => HTMLElement | undefined;
  /** The window the image moves in. */
  readonly frame: () => HTMLElement | undefined;
  readonly hasFrame: () => boolean;
  readonly touchReady: () => boolean;
  readonly painted: () => ScreenFrameView | null;
  /** Call before a tap; the result says, after a refusal, whether a new session took over and the tap can go once more. */
  readonly watchRenewal: () => () => Promise<boolean>;
  /** Hears what the fingers do on the touchpad; direct touch tells it nothing. */
  readonly switchAway: PcSwitchAway;
  /** Something that may change the image is on its way to the PC. */
  readonly sent: () => void;
}

type TouchMode = 'direct' | 'pad';

/** The tap never left, or the PC refused it before running it (`not_allowed`): sending it again cannot repeat it. */
function notDelivered(error: unknown): boolean {
  return (
    error instanceof DirectNotSent || (error instanceof HttpErrorResponse && error.status === 400)
  );
}

export class ScreenInput {
  readonly mode = signal<TouchMode>('direct');
  readonly notice = signal<string | null>(null);
  private readonly view = new ImageView(1, 1);
  /** The image was above its normal size since it last rested: a pinch that ends at that size puts it back in place. */
  private enlarged = false;
  private readonly zoom = signal({ scale: 1, panX: 0, panY: 0, changed: false });

  /** The local zoom factor of the image (1 to 4). */
  readonly scale = computed(() => this.zoom().scale);
  /** Counts the pinch moves: the page shows the zoom value while it keeps changing. */
  readonly pinchTick = signal(0);
  readonly viewTransform = computed(() => {
    const { scale, panX, panY, changed } = this.zoom();
    return changed ? `translate(${panX}px, ${panY}px) scale(${scale})` : null;
  });

  private readonly touch = new ScreenTouch(
    {
      tap: (button, action, at) => this.tapAt(button, action, at),
      drag: (at) => this.dragTo(at),
      pinch: (factor, center, dx, dy) => this.pinchView(factor, center, dx, dy),
      pinchEnd: () => {
        if (this.enlarged && this.view.scale === MIN_ZOOM) this.resetZoom();
      },
      emptyDouble: () => this.resetZoom(),
      pan: (dx, dy) => this.panView(dx, dy),
      scroll: (dx, dy) => {
        this.options.store.scrollPointer(dx, dy);
        this.options.sent();
      },
    },
    DEFAULT_SCREEN_TOUCH,
  );
  private readonly pad = new PadGesture({
    move: (dx, dy, elapsedMs) => {
      this.options.store.movePointer(dx, dy, elapsedMs);
      // The pointer alone is drawn apart from the image; what it drags is part of it.
      if (this.options.store.dragging()) this.options.sent();
    },
    scroll: (dx, dy, elapsedMs) => {
      this.options.store.scrollPointer(dx, dy, elapsedMs);
      this.options.sent();
    },
    tap: (button) => {
      void this.options.store.click(button);
      this.options.sent();
    },
    dragStart: () => {
      void this.options.store.startDrag();
      this.options.sent();
    },
    dragEnd: () => {
      void this.options.store.release({ persistent: true });
      this.options.sent();
    },
    moveStart: () => this.options.switchAway.moved(),
  });

  constructor(private readonly options: ScreenInputOptions) {}

  /** A finger is on the image. */
  get touching(): boolean {
    return this.touch.active || this.pad.active;
  }

  toggleMode(): void {
    this.settleTouch();
    this.mode.update((mode) => (mode === 'direct' ? 'pad' : 'direct'));
  }

  resetZoom(): void {
    // A tap that still waited would be sent to another point of the image.
    if (this.view.changed) this.touch.discardPending();
    this.view.reset();
    this.enlarged = false;
    this.syncZoom();
  }

  onDown(event: PointerEvent): void {
    if (!this.options.access.touch() || !this.options.hasFrame()) return;
    event.preventDefault();
    (event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId);
    const at = this.pointOf(event);
    if (!at) return;
    const id = event.pointerId ?? 0;
    const moved = this.syncStage();
    // In touchpad mode the whole frame is the touchpad; in direct touch a gesture from the empty part moves the image.
    if (this.mode() === 'pad') {
      if (!this.pad.active) this.options.store.beginGesture();
      this.options.switchAway.touched();
      this.pad.down(id, event.clientX, event.clientY, event.timeStamp);
    } else {
      if (moved || !this.options.touchReady()) return;
      this.touch.down(id, at.x, at.y, event.timeStamp, this.view.contains(at));
    }
  }

  onMove(event: PointerEvent): void {
    const id = event.pointerId ?? 0;
    // The touchpad only wants steps, measured on the window: the area may grow or shrink under the finger.
    if (this.mode() === 'pad') {
      this.pad.move(id, event.clientX, event.clientY, event.timeStamp);
      return;
    }
    const at = this.pointOf(event);
    if (at) this.touch.move(id, at.x, at.y);
  }

  onUp(event: PointerEvent): void {
    const id = event.pointerId ?? 0;
    if (this.mode() === 'pad') {
      this.pad.up(id, event.timeStamp);
      if (!this.pad.active) {
        this.options.store.endGesture();
        this.options.switchAway.released();
      }
    } else {
      this.touch.up(id, event.timeStamp);
    }
  }

  onCancel(): void {
    this.settleTouch();
  }

  settleTouch(): void {
    this.touch.cancel();
    if (this.pad.active) this.options.switchAway.released();
    this.pad.cancel();
  }

  syncStage(): boolean {
    const stage = this.options.stage();
    if (!stage || stage.clientWidth <= 0 || stage.clientHeight <= 0) return false;
    const { clientWidth: width, clientHeight: height } = stage;
    const frame = this.frameAround(stage);
    if (this.view.fits(width, height, frame)) return false;
    const moved = this.view.resize(width, height, frame);
    this.syncZoom();
    // A direct touch would now fall on another point of the image; a gesture of the touchpad has nothing to do with it.
    if (moved && this.mode() === 'direct') this.settleTouch();
    return moved;
  }

  /** The inside of the frame, seen from the top left corner of the image at rest. */
  private frameAround(stage: HTMLElement): ViewRect {
    const frame = this.options.frame();
    if (!frame || frame.clientWidth <= 0 || frame.clientHeight <= 0)
      return { left: 0, top: 0, width: stage.clientWidth, height: stage.clientHeight };
    return {
      left: -stage.offsetLeft,
      top: -stage.offsetTop,
      width: frame.clientWidth,
      height: frame.clientHeight,
    };
  }

  private pointOf(event: PointerEvent): TouchPoint | null {
    const stage = this.options.stage();
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    return {
      x: event.clientX - rect.left - stage.clientLeft,
      y: event.clientY - rect.top - stage.clientTop,
    };
  }

  private targetAt(at: TouchPoint, release = false) {
    const painted = this.options.painted();
    if (!painted || (!release && !this.options.touchReady())) return null;
    return tapTarget(painted.monitor, painted.layout ?? 0, this.view.toImage(at), this.view.size);
  }

  private tapAt(
    button: 'LEFT' | 'RIGHT',
    action: 'CLICK' | 'DOUBLE' | 'DOWN' | 'UP',
    at: TouchPoint,
  ): void {
    // On the enlarged image the double tap is the way back to the normal size, and not a double click on the PC.
    if (action === 'DOUBLE' && this.view.scale !== MIN_ZOOM) {
      this.resetZoom();
      return;
    }
    const target = this.targetAt(at, action === 'UP');
    if (!target) return;
    if (!this.options.direct.accepts('pc.tap.v1')) {
      this.notice.set(this.noChannelText());
      return;
    }
    const { direct } = this.options;
    const control = direct.pcSessionId();
    const send = () => {
      const answer = direct.command('pc.tap.v1', { ...target, button, action });
      this.options.sent();
      return answer;
    };
    const renewed = this.options.watchRenewal();
    const whole = action === 'CLICK' || action === 'DOUBLE';
    const sent = send().catch(async (error: unknown) => {
      // Refused before it ran because the session was being replaced: a whole tap goes once more, in the new one, while the
      // control it was made on is still the present one.
      if (
        whole &&
        notDelivered(error) &&
        (await renewed()) &&
        control !== null &&
        direct.pcSessionId() === control
      )
        return send();
      throw error;
    });
    const settle = (notice: string | null) => {
      const present = direct.pcSessionId();
      if (present === null || present === control) this.notice.set(notice);
    };
    sent.then(
      () => settle(null),
      (error: unknown) => settle(this.refusal(error)),
    );
  }

  private dragTo(at: TouchPoint): void {
    const target = this.targetAt(at);
    if (!target) return;
    try {
      this.options.direct.sendAbsolute(target);
      this.options.sent();
    } catch (error) {
      this.notice.set(this.refusal(error));
    }
  }

  private pinchView(factor: number, center: TouchPoint, dx: number, dy: number): void {
    this.view.pinch(factor, center, dx, dy);
    if (this.view.scale > MIN_ZOOM) this.enlarged = true;
    this.syncZoom();
    this.pinchTick.update((tick) => tick + 1);
  }

  private panView(dx: number, dy: number): void {
    this.view.move(dx, dy);
    this.syncZoom();
  }

  private syncZoom(): void {
    const { scale, panX, panY, changed } = this.view;
    this.zoom.set({ scale, panX, panY, changed });
  }

  private refusal(error: unknown): string {
    if (error instanceof DirectNotSent) return this.noChannelText();
    const code = (error as { error?: { agentError?: unknown } } | null)?.error?.agentError;
    if (code === 'stale_layout') {
      return $localize`:@@pc.screen.stale:Os monitores do PC mudaram. Espere a imagem atualizar e toque de novo.`;
    }
    const failure = pcFailureOf(error);
    return failure.kind === 'elevated'
      ? $localize`:@@pc.screen.tap.elevated:Há uma janela de administrador nesse ponto: o Windows não deixa clicar nela daqui.`
      : $localize`:@@pc.screen.tap.failed:O toque não chegou ao PC.`;
  }

  private noChannelText(): string {
    return $localize`:@@pc.screen.tap.channel:O toque na tela precisa do canal direto com o PC, que não está ativo agora.`;
  }
}
