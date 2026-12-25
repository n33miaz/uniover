import { Injectable, InjectionToken, type OnDestroy, inject, signal } from '@angular/core';

export interface PcSwitchAwayConfig {
  /** How long (ms) after the last finger left the Mouse/Screen switch comes back. */
  readonly backMs: number;
}

export const PC_SWITCH_AWAY = new InjectionToken<PcSwitchAwayConfig>('PC_SWITCH_AWAY', {
  providedIn: 'root',
  factory: () => ({ backMs: 1_000 }),
});

/**
 * Decides whether the Mouse/Screen switch gives its place to the touch area: away while fingers move the mouse, back a
 * while after the last one left. The pages only tell what the fingers do; the shell tells when the switch is needed.
 */
@Injectable({ providedIn: 'root' })
export class PcSwitchAway implements OnDestroy {
  private readonly config = inject(PC_SWITCH_AWAY);
  private readonly hidden = signal(false);
  private readonly still = signal(true);
  private needed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  readonly away = this.hidden.asReadonly();
  /** The switch takes its place with no slide: something needs it now. */
  readonly atOnce = this.still.asReadonly();

  /** A finger landed: the wait of the previous movement stops until it leaves. */
  touched(): void {
    clearTimeout(this.timer);
  }

  /** The fingers started to move. */
  moved(): void {
    clearTimeout(this.timer);
    if (this.needed) return;
    this.still.set(false);
    this.hidden.set(true);
  }

  /** The last finger left. */
  released(): void {
    clearTimeout(this.timer);
    if (this.hidden()) this.timer = setTimeout(() => this.hidden.set(false), this.config.backMs);
  }

  /** Back now, without the wait; the next movement hides it again. */
  show(): void {
    clearTimeout(this.timer);
    this.still.set(true);
    this.hidden.set(false);
  }

  /** While something needs the switch on show it is back, and no movement hides it. */
  hold(needed: boolean): void {
    this.needed = needed;
    if (needed) this.show();
  }

  ngOnDestroy(): void {
    clearTimeout(this.timer);
  }
}
