import { Injectable, computed, inject, signal } from '@angular/core';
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

/** Shared by the power sheet and the power page; one account never sees another account's countdown. */
@Injectable({ providedIn: 'root' })
export class PcCountdownState {
  private readonly account = inject(AccountScope).id;
  private readonly held = signal<PcCountdown | null>(null);
  readonly current = computed(() => {
    const value = this.held();
    return value !== null && value.account === this.account() ? value : null;
  });

  begin(value: Omit<PcCountdown, 'account'>): void {
    this.held.set({ ...value, account: this.account() });
  }

  clear(): void {
    this.held.set(null);
  }
}
