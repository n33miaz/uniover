import { DestroyRef, Directive, InjectionToken, inject, input, signal } from '@angular/core';

/** The icon motion each key plays on a press; the keyframes are the TV ones (`styles.css`, "Animação de toque"). */
export type PcPressKind =
  'pop' | 'keyboard' | 'power' | 'more' | 'back' | 'up' | 'down' | 'left' | 'right';

/** How long a pressed key stays lit after the finger leaves, and how long the light takes to fade (the TV values). */
export interface PcPressLight {
  readonly holdMs: number;
  readonly fadeMs: number;
}

export const PC_PRESS_LIGHT = new InjectionToken<PcPressLight>('PC_PRESS_LIGHT', {
  providedIn: 'root',
  factory: () => ({ holdMs: 1600, fadeMs: 900 }),
});

/**
 * The TV remote's press feedback for the PC keys: the colour grows from the centre while the finger is down (`lit`), stays
 * `holdMs` and fades in `fadeMs`; a click plays the icon motion (`fx`). Styles live in the component CSS (`[data-fx]`).
 */
@Directive({
  selector: '[appPcPress]',
  host: {
    '[attr.data-fx]': 'appPcPress() || "pop"',
    '[class.fx]': 'playing()',
    '[class.lit]': 'lit()',
    '[style.--press-fade-ms]': 'light.fadeMs + "ms"',
    '(pointerdown)': 'down($event)',
    '(pointerup)': 'dim()',
    '(pointercancel)': 'dim()',
    '(pointerleave)': 'dim()',
    '(click)': 'play()',
    '(animationend)': 'playing.set(false)',
  },
})
export class PcPress {
  readonly appPcPress = input<PcPressKind | ''>('pop');
  protected readonly light = inject(PC_PRESS_LIGHT);
  protected readonly playing = signal(false);
  protected readonly lit = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected down(event: PointerEvent): void {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    clearTimeout(this.timer);
    this.lit.set(true);
  }

  protected dim(): void {
    if (!this.lit()) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.lit.set(false), this.light.holdMs);
  }

  protected play(): void {
    this.playing.set(false);
    queueMicrotask(() => this.playing.set(true));
    this.dim();
  }
}
