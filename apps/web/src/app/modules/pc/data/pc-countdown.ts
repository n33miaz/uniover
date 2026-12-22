import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { AccountScope } from '../../../core/session/account-scope';

/** The power countdown the agent is running, so the cancel button survives closing and reopening the power sheet. */
export interface PcCountdown {
  readonly account: string | null;
  readonly kind: 'SHUTDOWN' | 'RESTART';
  readonly countdownId: string | null;
  /** The outcome the state already carried when the countdown began: only another one concerns it. */
  readonly seenOutcome: string | null;
  readonly expiresAt: number;
}

/**
 * Shared by the power sheet and the power page. Each account keeps its own countdown (starting one in account B leaves A's
 * alone), and each countdown expires on its own timer. `end` removes only the countdown it names, so a late answer or
 * timer of an older countdown never removes a newer one.
 */
@Injectable({ providedIn: 'root' })
export class PcCountdownState {
  private readonly account = inject(AccountScope).id;
  private readonly held = signal<ReadonlyMap<string | null, PcCountdown>>(new Map());
  private readonly timers = new Map<PcCountdown, ReturnType<typeof setTimeout>>();
  readonly current = computed(() => this.held().get(this.account()) ?? null);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      for (const timer of this.timers.values()) clearTimeout(timer);
      this.timers.clear();
    });
  }

  /**
   * Holds a countdown for the account that asked for it, replacing only that account's previous one. The caller reads the
   * account before the request: by the time the answer arrives another one may be active.
   */
  begin(value: PcCountdown): PcCountdown {
    const entry: PcCountdown = { ...value };
    const previous = this.held().get(entry.account);
    if (previous !== undefined) this.stopTimer(previous);
    const ms = entry.expiresAt - Date.now();
    if (ms <= 0) {
      this.remove(entry.account, previous);
      return entry;
    }
    this.held.update((map) => new Map(map).set(entry.account, entry));
    this.timers.set(
      entry,
      setTimeout(() => this.end(entry), ms),
    );
    return entry;
  }

  /** The countdown ended (cancelled, gone or expired): removed only if it is still the one held for its account. */
  end(entry: PcCountdown): void {
    this.stopTimer(entry);
    if (this.held().get(entry.account) === entry) this.remove(entry.account, entry);
  }

  private remove(account: string | null, entry: PcCountdown | undefined): void {
    if (entry === undefined) return;
    this.held.update((map) => {
      const next = new Map(map);
      next.delete(account);
      return next;
    });
  }

  private stopTimer(entry: PcCountdown): void {
    const timer = this.timers.get(entry);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(entry);
  }
}
