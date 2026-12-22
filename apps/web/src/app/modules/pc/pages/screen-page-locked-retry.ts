import { type WritableSignal } from '@angular/core';
import { LOCKED_RETRY_DELAYS_MS, LOCKED_RETRY_LIMIT_MS } from '../data/screen-connection-state';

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
 * usually short: the page tries again with a growing wait until a frame arrives, the user leaves or stops, or the limit
 * passes. Each attempt is a normal open (same approval, same checks on the PC).
 */
export class ScreenPageLockedRetry {
  /** Monitor on show when the PC locked: a retry cancelled or given up takes it along. */
  private lockedMonitorId: number | null = null;
  /** Pending automatic reopen: the monitor to ask for, how many attempts and how long they waited. */
  private retry: {
    monitorId: number | null;
    attempt: number;
    waited: number;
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

  /** Back on a page that is still locked. */
  resume(): void {
    this.schedule(this.lockedMonitorId);
  }

  cancel(): void {
    if (this.retry?.timer !== undefined) clearTimeout(this.retry.timer);
    this.retry = null;
    this.sources.autoResume.set(false);
  }

  private schedule(monitorId: number | null): void {
    const retry = this.retry ?? { monitorId, attempt: 0, waited: 0 };
    if (retry.timer !== undefined) return;
    if (monitorId !== null) retry.monitorId = monitorId;
    const delay =
      LOCKED_RETRY_DELAYS_MS[Math.min(retry.attempt, LOCKED_RETRY_DELAYS_MS.length - 1)] ?? 0;
    if (!this.sources.canOpen() || delay <= 0 || retry.waited + delay > LOCKED_RETRY_LIMIT_MS) {
      this.cancel();
      return;
    }
    retry.attempt += 1;
    retry.waited += delay;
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
