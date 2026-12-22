import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { AccountScope } from '../../../core/session/account-scope';

/** The power countdown the agent is running, so the cancel button survives closing and reopening the power sheet. */
export interface PcCountdown {
  readonly account: string | null;
  /** The PC that is counting; `null` with an API that does not identify it. */
  readonly pc: string | null;
  readonly kind: 'SHUTDOWN' | 'RESTART';
  readonly countdownId: string | null;
  /** The outcome the state already carried when the countdown began: only another one concerns it. */
  readonly seenOutcome: string | null;
  readonly expiresAt: number;
}

type Holder = Pick<PcCountdown, 'account' | 'pc'>;
const keyOf = ({ account, pc }: Holder) => JSON.stringify([account, pc]);

/**
 * Shared by the power sheet and the power page. Each PC of each account keeps its own countdown (starting one in B leaves
 * A's alone, and a cancel never reaches another PC), and each countdown expires on its own timer. `end` removes only the countdown it names, so a late answer or
 * timer of an older countdown never removes a newer one.
 */
@Injectable({ providedIn: 'root' })
export class PcCountdownState {
  private readonly account = inject(AccountScope).id;
  private readonly availability = inject(PcAvailability);
  private readonly held = signal<ReadonlyMap<string, PcCountdown>>(new Map());
  private readonly timers = new Map<PcCountdown, ReturnType<typeof setTimeout>>();
  readonly current = computed(
    () =>
      this.held().get(keyOf({ account: this.account(), pc: this.availability.inUse() })) ?? null,
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      for (const timer of this.timers.values()) clearTimeout(timer);
      this.timers.clear();
    });
  }

  /**
   * Holds a countdown for the account and PC it was asked for, replacing only their previous one. The caller reads both
   * before the request: by the time the answer arrives others may be active.
   */
  begin(value: PcCountdown): PcCountdown {
    const entry: PcCountdown = { ...value };
    const key = keyOf(entry);
    const previous = this.held().get(key);
    if (previous !== undefined) this.stopTimer(previous);
    const ms = entry.expiresAt - Date.now();
    if (ms <= 0) {
      this.remove(previous);
      return entry;
    }
    this.held.update((map) => new Map(map).set(key, entry));
    this.timers.set(
      entry,
      setTimeout(() => this.end(entry), ms),
    );
    return entry;
  }

  /** The countdown ended (cancelled, gone or expired): removed only if it is still the one held for its PC. */
  end(entry: PcCountdown): void {
    this.stopTimer(entry);
    if (this.held().get(keyOf(entry)) === entry) this.remove(entry);
  }

  private remove(entry: PcCountdown | undefined): void {
    if (entry === undefined) return;
    this.held.update((map) => {
      const next = new Map(map);
      next.delete(keyOf(entry));
      return next;
    });
  }

  private stopTimer(entry: PcCountdown): void {
    const timer = this.timers.get(entry);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(entry);
  }
}
