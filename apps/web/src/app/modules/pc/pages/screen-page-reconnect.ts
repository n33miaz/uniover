import { type Signal, effect, signal, untracked } from '@angular/core';
import type { ScreenConnectionState } from '../data/screen-connection-state';
import {
  type ScreenFailureCause,
  refusedScreenFailure,
  retryableScreenFailure,
} from '../data/screen-failure';

/** What the reconnect reads from the page and how it asks for a new session; each is read at the time of use. */
export interface ScreenReconnectSources {
  readonly state: ScreenConnectionState;
  readonly canOpen: Signal<boolean>;
  /** The page is on show: hidden, no attempt opens. */
  readonly visible: Signal<boolean>;
  /** The document is going away: nothing may open a session that would outlive it. */
  readonly leaving: Signal<boolean>;
  /** The latency probe holds the only screen session of the phone. */
  readonly probing: Signal<boolean>;
  readonly warm: Signal<boolean>;
  /** Waits (ms) between the attempts after a drop; the last value repeats. */
  readonly delaysMs: Signal<readonly number[]>;
  /** How long (ms) the last image may wait under "Reconectando". */
  readonly limitMs: Signal<number>;
  /** Wait (ms) between the quiet attempts. */
  readonly quietRetryMs: Signal<number>;
  readonly reopen: (monitorId: number | null) => void;
  /** Opens a session behind what is on show. */
  readonly openBehind: (monitorId: number | null) => void;
  /** That time ran out: the last image gives way to the icon, and the quiet attempts take over. */
  readonly giveUp: (cause: ScreenFailureCause) => void;
}

/**
 * When the screen opens again after a drop or a try that failed: attempts in a row with a growing wait, keeping the last
 * frame if there is one, and then a quiet attempt from time to time, with no end. What each drop means stays with the page.
 */
export class ScreenPageReconnect {
  /** Automatic reconnect after a drop: attempts in a row without a frame and the pending wait. */
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The wait between two attempts is over: the next one opens as soon as the channel is up and the page is visible. */
  private readonly due = signal(false);
  /** The end of the time the last image may wait, and the cause it ends with. */
  private limit: ReturnType<typeof setTimeout> | undefined;
  /** That time ended with an attempt open, which is not cut: only if it fails the image goes. */
  private overdue = false;
  private lastDrop: ScreenFailureCause = 'channel-closed';
  private readonly trying = signal(false);
  /** Quiet attempts go on behind the icon. */
  readonly stillTrying = this.trying.asReadonly();
  private readonly quietDue = signal(false);
  private quietTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly sources: ScreenReconnectSources) {}

  /** A drop is being replaced, or an attempt was made since the last frame. */
  get underway(): boolean {
    return this.sources.state.reconnecting() || this.attempt > 0;
  }

  /** Opens each attempt when its time comes. Call it from an injection context. */
  watch(): void {
    const { state, canOpen } = this.sources;
    // The wait after a drop is over: the next attempt opens once the direct channel is up and the page is on show (a parent
    // channel that dropped too comes back first, with a new session id).
    effect(() => {
      if (this.due() && canOpen() && this.free())
        untracked(() => {
          this.due.set(false);
          if (state.link || !state.reconnecting()) return;
          this.attempt += 1;
          this.sources.reopen(state.monitorId());
        });
    });
    // What was waiting for its time goes at once when the page is on show again or the channel is back.
    let away = false;
    effect(() => {
      const here = canOpen() && this.sources.visible();
      if (here && away) untracked(() => this.hurry());
      away = !here;
    });
    // Whatever ended the page here, it goes on being tried, unless the person has to act.
    effect(() => {
      if (!this.sources.warm() || state.phase() !== 'failed' || this.trying()) return;
      const cause = state.failure();
      if (cause !== null && !refusedScreenFailure(cause)) untracked(() => this.planQuiet());
    });
    // The quiet attempt: from time to time, and at once when the channel is back.
    effect(() => {
      if (!this.trying()) return;
      if (!canOpen()) {
        this.quietDue.set(true);
        return;
      }
      if (this.quietDue() && this.free())
        untracked(() => {
          this.quietDue.set(false);
          if (state.link || state.standby) return;
          this.sources.openBehind(state.monitorId());
        });
    });
  }

  /**
   * Plans the next automatic attempt after `cause`; `false` when this drop is not retried (not warm, a refusal, the page
   * going away) or the last image waited long enough (`limitMs`).
   */
  schedule(cause: ScreenFailureCause): boolean {
    const { state, warm, leaving, delaysMs, limitMs, giveUp } = this.sources;
    if (!warm() || leaving() || this.overdue || !retryableScreenFailure(cause)) return false;
    const delays = delaysMs();
    const delay = delays[Math.min(this.attempt, delays.length - 1)] ?? 0;
    clearTimeout(this.timer);
    this.due.set(false);
    state.reconnecting.set(true);
    this.lastDrop = cause;
    this.limit ??= setTimeout(() => {
      if (state.link) this.overdue = true;
      else giveUp(this.lastDrop);
    }, limitMs());
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.due.set(true);
    }, delay);
    return true;
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.limit);
    this.limit = undefined;
    this.overdue = false;
    this.attempt = 0;
    this.due.set(false);
    this.sources.state.reconnecting.set(false);
  }

  /** The next attempt does not wait for its time, and the waits start again. */
  hurry(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.attempt = 0;
      this.due.set(true);
    }
    if (this.trying()) this.hurryQuiet();
  }

  /** Plans a quiet attempt for after `quietRetryMs`. */
  planQuiet(): void {
    this.trying.set(true);
    this.quietDue.set(false);
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => this.quietDue.set(true), this.sources.quietRetryMs());
  }

  /** The channel changed: the quiet attempt does not wait for its time. */
  hurryQuiet(): void {
    this.quietDue.set(true);
  }

  stopQuiet(): void {
    clearTimeout(this.quietTimer);
    this.trying.set(false);
    this.quietDue.set(false);
  }

  private free(): boolean {
    const { visible, probing, leaving } = this.sources;
    return visible() && !probing() && !leaving();
  }
}
