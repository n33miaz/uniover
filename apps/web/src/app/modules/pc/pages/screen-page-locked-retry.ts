import { type WritableSignal } from '@angular/core';
import { LOCKED_RETRY_DELAYS_MS } from '../data/screen-connection-state';

/** What the retry reads from the page and how it asks for a new session; each is read at the time of use. */
export interface ScreenLockedRetrySources {
  /** See `ScreenConnectionState.autoResume`: on while a retry is under way. */
  readonly autoResume: WritableSignal<boolean>;
  readonly canOpen: () => boolean;
  /** The page is still locked with no session open. */
  readonly stillLocked: () => boolean;
  readonly reopen: (monitorId: number | null) => void;
}

/**
 * The PC closed the screen because Windows switched to the secure desktop (lock screen, UAC or a password prompt), which
 * a process in the user session can neither capture nor send input to. Nothing here can answer that prompt, but it is
 * usually short: the page tries again with a growing wait until a frame arrives or the user leaves. Each attempt is a
 * normal open (same approval, same checks on the PC).
 */
export class ScreenPageLockedRetry {
  /** Monitor on show when the PC locked: a cancelled retry takes it along. */
  private lockedMonitorId: number | null = null;
  /** Pending automatic reopen: the monitor to ask for and how many attempts. */
  private retry: {
    monitorId: number | null;
    attempt: number;
    timer?: ReturnType<typeof setTimeout>;
  } | null = null;

  constructor(private readonly sources: ScreenLockedRetrySources) {}

  /** An attempt is waiting for its time. */
  get scheduled(): boolean {
    return this.retry?.timer !== undefined;
  }

  /** The PC locked with `monitorId` on show. */
  start(monitorId: number | null): void {
    this.lockedMonitorId = monitorId;
    this.schedule(monitorId);
  }

  /** The page, the network or the direct channel is back and the PC is still locked: asks now, with the waits from the start. */
  resume(): void {
    this.cancel();
    this.schedule(this.lockedMonitorId, 0);
  }

  cancel(): void {
    if (this.retry?.timer !== undefined) clearTimeout(this.retry.timer);
    this.retry = null;
    this.sources.autoResume.set(false);
  }

  private schedule(monitorId: number | null, wait?: number): void {
    const retry = this.retry ?? { monitorId, attempt: 0 };
    if (retry.timer !== undefined) return;
    if (monitorId !== null) retry.monitorId = monitorId;
    if (!this.sources.canOpen()) {
      this.cancel();
      return;
    }
    const last = LOCKED_RETRY_DELAYS_MS.length - 1;
    const delay = wait ?? LOCKED_RETRY_DELAYS_MS[Math.min(retry.attempt, last)];
    if (wait === undefined) retry.attempt += 1;
    retry.timer = setTimeout(() => {
      if (this.retry !== retry) return;
      retry.timer = undefined;
      if (!this.sources.stillLocked() || !this.sources.canOpen()) {
        this.cancel();
        return;
      }
      this.sources.reopen(retry.monitorId);
    }, delay);
    this.retry = retry;
    this.sources.autoResume.set(true);
  }
}
