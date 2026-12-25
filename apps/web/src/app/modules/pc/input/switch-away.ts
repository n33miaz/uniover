import {
  Injectable,
  InjectionToken,
  type OnDestroy,
  computed,
  inject,
  signal,
} from '@angular/core';

export interface PcSwitchAwayConfig {
  /** How long (ms) after the last finger left the Mouse/Screen switch comes back. */
  readonly backMs: number;
}

export const PC_SWITCH_AWAY = new InjectionToken<PcSwitchAwayConfig>('PC_SWITCH_AWAY', {
  providedIn: 'root',
  factory: () => ({ backMs: 1_000 }),
});

/**
 * Decides whether the Mouse/Screen switch gives its place to the touch area. Two things put it away: fingers that move the
 * mouse (it is back a while after the last one left) and the phone that types (back as soon as the keyboard closes). The
 * pages only tell what the fingers and the keyboard do; the shell tells when the switch is needed.
 */
@Injectable({ providedIn: 'root' })
export class PcSwitchAway implements OnDestroy {
  private readonly config = inject(PC_SWITCH_AWAY);
  private readonly moving = signal(false);
  private readonly typed = signal(false);
  private readonly needed = signal(false);
  private readonly still = signal(true);
  private movable = true;
  private timer: ReturnType<typeof setTimeout> | undefined;

  readonly away = computed(() => !this.needed() && (this.moving() || this.typed()));
  /** The switch takes its place with no slide: something needs it now. */
  readonly atOnce = this.still.asReadonly();

  /** A finger landed: the wait of the previous movement stops until it leaves. */
  touched(): void {
    this.stopWait();
  }

  /** The fingers started to move. */
  moved(): void {
    this.stopWait();
    if (this.needed() || !this.movable) return;
    this.still.set(false);
    this.moving.set(true);
  }

  /** The last finger left. */
  released(): void {
    this.stopWait();
    if (this.moving()) this.timer = setTimeout(() => this.settle(), this.config.backMs);
  }

  /** The phone keyboard opened or closed: the switch is away in between, and its return waits for no movement that is over. */
  typing(on: boolean): void {
    if (on === this.typed()) return;
    if (!this.needed()) this.still.set(false);
    this.typed.set(on);
    if (!on && this.timer !== undefined) this.settle();
  }

  /** Ends the movement now, without the wait; the next one hides the switch again. */
  show(): void {
    this.settle();
    this.still.set(true);
  }

  /** While something needs the switch on show it is back, and neither a movement nor the typing hides it. */
  hold(needed: boolean): void {
    this.needed.set(needed);
    if (needed) this.show();
    else if (this.typed()) this.still.set(false);
  }

  /** Whether the fingers may hide the switch; where they stop doing it, what they hid is back at once. */
  allowMoves(allowed: boolean): void {
    this.movable = allowed;
    if (!allowed && this.moving()) this.show();
  }

  /** Another tab, or none: nothing of the previous one is left. */
  reset(): void {
    this.typed.set(false);
    this.show();
  }

  ngOnDestroy(): void {
    this.stopWait();
  }

  private settle(): void {
    this.stopWait();
    this.moving.set(false);
  }

  private stopWait(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
