import { type Signal, effect, signal, untracked } from '@angular/core';
import type { ScreenConnectionState } from '../data/screen-connection-state';
import type { ScreenPageLockedRetry } from './screen-page-locked-retry';

/** What the background handling reads from the page and how it closes and opens the session. */
export interface ScreenBackgroundSources {
  readonly doc: Document;
  readonly state: ScreenConnectionState;
  readonly canOpen: Signal<boolean>;
  /** How long (ms) a hidden page keeps the session with the frames paused; 0 closes it at once. */
  readonly graceMs: Signal<number>;
  readonly lockedRetry: Pick<ScreenPageLockedRetry, 'cancel' | 'resume'>;
  readonly cancelReconnect: () => void;
  /** Closes the session and moves to `next`; with `keepView` the last frame stays. */
  readonly close: (next: 'idle' | 'paused', keepView?: boolean) => void;
  readonly reopen: (monitorId: number | null) => void;
  /** Back with the direct channel away: hands the screen over to the reconnect; `false` when it is not one to reconnect. */
  readonly reconnect: () => boolean;
}

/**
 * What happens to the screen session when the page is hidden, comes back or goes away: a short trip to the background only
 * pauses the frames, a long one closes the session with the last frame kept, and the return opens another one.
 */
export class ScreenPageBackground {
  private readonly shown = signal(true);
  /** The page is on show (`visibilitychange`). */
  readonly visible = this.shown.asReadonly();
  private readonly gone = signal(false);
  /** The document is going away (`pagehide`): the warm screen must not open a session that would outlive it. */
  readonly leaving = this.gone.asReadonly();
  /** The page went to the background with the screen open: it reopens when it is back and the channel is ready. */
  private readonly resumePending = signal(false);
  /** Closes the paused session when the page stays hidden longer than `graceMs`. */
  private graceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly sources: ScreenBackgroundSources) {}

  /** Follows the page until `destroy`. Call it from an injection context. */
  watch(): void {
    const { doc, canOpen } = this.sources;
    // Back from the background while the direct channel was still reconnecting: reopen as soon as it is ready.
    effect(() => {
      if (this.resumePending() && canOpen() && doc.visibilityState !== 'hidden')
        untracked(() => this.resume());
    });
    doc.addEventListener('visibilitychange', this.visibilityChange);
    doc.defaultView?.addEventListener('pagehide', this.pageHide);
    doc.defaultView?.addEventListener('pageshow', this.pageShow);
  }

  destroy(): void {
    const { doc } = this.sources;
    doc.removeEventListener('visibilitychange', this.visibilityChange);
    doc.defaultView?.removeEventListener('pagehide', this.pageHide);
    doc.defaultView?.removeEventListener('pageshow', this.pageShow);
    this.leave();
  }

  /** The screen was stopped: the return does not open it again. */
  forgetResume(): void {
    this.resumePending.set(false);
  }

  /** Hidden, a session that ended or is due for a change is closed without waiting for the grace time; `false` on show. */
  pauseIfHidden(): boolean {
    if (this.shown()) return false;
    clearTimeout(this.graceTimer);
    this.pause();
    return true;
  }

  private readonly visibilityChange = (): void => {
    const { doc, state, canOpen, graceMs, lockedRetry } = this.sources;
    const hidden = doc.visibilityState === 'hidden';
    this.shown.set(!hidden);
    // The time counts from the last time the page was hidden, and never runs with the page on show.
    clearTimeout(this.graceTimer);
    if (hidden) {
      // Nothing reopens in the background: a locked PC is checked again when the page comes back.
      lockedRetry.cancel();
      // A short trip away (another app, the notification shade) keeps the session with the frames paused; only a long
      // one closes it, keeping the last frame for the return.
      state.link?.loop.stop();
      const grace = graceMs();
      if (grace > 0 && state.link !== null) {
        this.graceTimer = setTimeout(() => this.pause(), grace);
      } else {
        this.pause();
      }
    } else if (state.link !== null) {
      if (state.phase() === 'live' && !state.link.ended) state.link.loop.start();
    } else if (this.resumePending()) {
      if (canOpen()) this.resume();
      // Not one to reconnect: the reopen waits in `resumePending` until the direct channel is ready (see the effect above).
      else if (this.sources.reconnect()) {
        this.resumePending.set(false);
        state.phase.set('connecting');
      }
    } else if (state.phase() === 'locked') {
      // A new round, even after the previous one gave up.
      lockedRetry.resume();
    }
  };

  private readonly pageHide = (): void => {
    this.gone.set(true);
    this.leave();
  };

  /** Back from the back-forward cache: the warm screen opens again. */
  private readonly pageShow = (): void => this.gone.set(false);

  private leave(): void {
    this.resumePending.set(false);
    this.sources.lockedRetry.cancel();
    this.sources.cancelReconnect();
    clearTimeout(this.graceTimer);
    this.sources.close('idle');
  }

  private resume(): void {
    const { state, reopen } = this.sources;
    this.resumePending.set(false);
    if (state.phase() === 'paused') reopen(state.monitorId());
  }

  /** The page stayed hidden: the session closes, the last frame stays, and the return opens a new one. */
  private pause(): void {
    const { state, cancelReconnect, close } = this.sources;
    this.graceTimer = undefined;
    const resume = state.link !== null || state.reconnecting();
    cancelReconnect();
    if (state.link !== null) close('paused', true);
    else if (resume) state.phase.set('paused');
    this.resumePending.set(resume);
  }
}
