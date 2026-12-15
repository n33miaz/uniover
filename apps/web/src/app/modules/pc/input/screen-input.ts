import { computed, signal } from '@angular/core';
import { DirectChannel, DirectNotSent } from '../../../core/direct/direct-channel';
import { pcFailureOf } from '../data/pc-failure';
import { PcStore } from '../data/pc-store';
import { PcScreenAccess } from '../data/screen-access';
import {
  DEFAULT_SCREEN_TOUCH,
  ImageView,
  ScreenTouch,
  tapTarget,
  type TouchPoint,
} from '../data/screen-touch';
import type { ScreenFrameView } from '../data/screen-connection-state';
import { PadGesture } from './pad-gesture';

interface ScreenInputOptions {
  readonly access: PcScreenAccess;
  readonly store: PcStore;
  readonly direct: DirectChannel;
  readonly stage: () => HTMLElement | undefined;
  readonly hasFrame: () => boolean;
  readonly touchReady: () => boolean;
  readonly painted: () => ScreenFrameView | null;
}

type TouchMode = 'direct' | 'pad';

export class ScreenInput {
  readonly mode = signal<TouchMode>('direct');
  /** "Rolar": ligado por padrão (dois dedos juntos rolam o PC; abrir ou fechar continua sendo zoom). */
  readonly scrolling = signal(true);
  readonly notice = signal<string | null>(null);
  private readonly view = new ImageView(1, 1);
  private readonly zoom = signal({ scale: 1, panX: 0, panY: 0 });

  readonly zoomed = computed(() => this.zoom().scale > 1);
  /** The local zoom factor of the image (1 to 4). */
  readonly scale = computed(() => this.zoom().scale);
  /** Counts the pinch moves: the page shows the zoom value while it keeps changing. */
  readonly pinchTick = signal(0);
  readonly viewTransform = computed(() => {
    const { scale, panX, panY } = this.zoom();
    return scale === 1 ? null : `translate(${panX}px, ${panY}px) scale(${scale})`;
  });

  private readonly touch = new ScreenTouch(
    {
      tap: (button, action, at) => this.tapAt(button, action, at),
      drag: (at) => this.dragTo(at),
      pinch: (factor, center, dx, dy) => this.pinchView(factor, center, dx, dy),
      scroll: (dx, dy) => this.options.store.scrollPointer(dx, dy),
    },
    DEFAULT_SCREEN_TOUCH,
  );
  private readonly pad = new PadGesture({
    move: (dx, dy, elapsedMs) => this.options.store.movePointer(dx, dy, elapsedMs),
    scroll: (dx, dy, elapsedMs) => this.options.store.scrollPointer(dx, dy, elapsedMs),
    tap: (button) => void this.options.store.click(button),
    dragStart: () => void this.options.store.startDrag(),
    dragEnd: () => void this.options.store.release(),
  });

  constructor(private readonly options: ScreenInputOptions) {}

  toggleMode(): void {
    this.settleTouch();
    this.mode.update((mode) => (mode === 'direct' ? 'pad' : 'direct'));
  }

  toggleScroll(): void {
    this.settleTouch();
    this.scrolling.update((on) => !on);
    this.touch.scrolling = this.scrolling();
  }

  resetZoom(): void {
    this.view.reset();
    this.syncZoom();
  }

  onDown(event: PointerEvent): void {
    if (!this.options.access.touch() || !this.options.hasFrame()) return;
    event.preventDefault();
    (event.currentTarget as Element | null)?.setPointerCapture?.(event.pointerId);
    const at = this.pointOf(event);
    if (!at) return;
    const id = event.pointerId ?? 0;
    if (this.mode() === 'pad') {
      if (!this.pad.active) this.options.store.beginGesture();
      this.pad.down(id, at.x, at.y, event.timeStamp);
    } else {
      if (this.syncStage() || !this.options.touchReady()) return;
      this.touch.down(id, at.x, at.y, event.timeStamp);
    }
  }

  onMove(event: PointerEvent): void {
    const at = this.pointOf(event);
    if (!at) return;
    const id = event.pointerId ?? 0;
    if (this.mode() === 'pad') this.pad.move(id, at.x, at.y, event.timeStamp);
    else this.touch.move(id, at.x, at.y);
  }

  onUp(event: PointerEvent): void {
    const id = event.pointerId ?? 0;
    if (this.mode() === 'pad') {
      this.pad.up(id, event.timeStamp);
      if (!this.pad.active) this.options.store.endGesture();
    } else {
      this.touch.up(id, event.timeStamp);
    }
  }

  onCancel(): void {
    this.settleTouch();
  }

  settleTouch(): void {
    const padDragging = this.pad.dragging;
    this.touch.cancel();
    this.pad.cancel();
    if (padDragging) void this.options.store.release();
  }

  syncStage(): boolean {
    const stage = this.options.stage();
    if (!stage || stage.clientWidth <= 0 || stage.clientHeight <= 0) return false;
    const size = this.view.size;
    if (size.width === stage.clientWidth && size.height === stage.clientHeight) return false;
    const moved = this.view.resize(stage.clientWidth, stage.clientHeight);
    this.syncZoom();
    if (moved) this.settleTouch();
    return moved;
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
    const target = this.targetAt(at, action === 'UP');
    if (!target) return;
    if (!this.options.direct.accepts('pc.tap.v1')) {
      this.notice.set(this.noChannelText());
      return;
    }
    this.options.direct.command('pc.tap.v1', { ...target, button, action }).then(
      () => this.notice.set(null),
      (error: unknown) => this.notice.set(this.refusal(error)),
    );
  }

  private dragTo(at: TouchPoint): void {
    const target = this.targetAt(at);
    if (!target) return;
    try {
      this.options.direct.sendAbsolute(target);
    } catch (error) {
      this.notice.set(this.refusal(error));
    }
  }

  private pinchView(factor: number, center: TouchPoint, dx: number, dy: number): void {
    this.view.pinch(factor, center, dx, dy);
    this.syncZoom();
    this.pinchTick.update((tick) => tick + 1);
  }

  private syncZoom(): void {
    this.zoom.set({ scale: this.view.scale, panX: this.view.panX, panY: this.view.panY });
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
