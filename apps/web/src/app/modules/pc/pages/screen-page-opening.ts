import { computed, type Signal } from '@angular/core';
import { type ScreenConnectionState } from '../data/screen-connection-state';
import { type ScreenPageApproval } from './screen-page-approval';
import { type ScreenPageBackground } from './screen-page-background';
import { type ScreenPageLink } from './screen-page-link';
import { type ScreenPageLoading } from './screen-page-loading';
import { type ScreenPageLockedRetry } from './screen-page-locked-retry';
import { type ScreenPageReconnect } from './screen-page-reconnect';
import { type ScreenPageSession } from './screen-page-session';

/** What opening reads from the page and the parts of it that start or end with a request. */
export interface ScreenOpeningSources {
  readonly state: ScreenConnectionState;
  readonly canOpen: Signal<boolean>;
  readonly warm: Signal<boolean>;
  readonly factory: (() => RTCPeerConnection) | null;
  readonly parentSessionId: Signal<string | null>;
  /** Another screen probe holds the lease: nothing is opened meanwhile. */
  readonly probing: Signal<boolean>;
  readonly approval: ScreenPageApproval;
  readonly lockedRetry: ScreenPageLockedRetry;
  readonly reconnection: ScreenPageReconnect;
  readonly background: ScreenPageBackground;
  readonly loadingLight: ScreenPageLoading;
  readonly session: ScreenPageSession;
  readonly linkLife: ScreenPageLink;
  readonly retryChannel: () => void;
  /** Closes the session in use, if any, and clears the screen. */
  readonly close: () => void;
}

/** Opens the screen session when something asks for it: the page, a tap on the area, or the reconnect button. */
export class ScreenPageOpening {
  constructor(private readonly sources: ScreenOpeningSources) {}

  /**
   * Whether the manual reconnect is offered: the direct channel is up and no approval is pending. Warm, the page reconnects
   * by itself, so it is only for a screen that is not open nor about to be.
   */
  readonly canReconnect = computed(() => {
    const { canOpen, warm, state } = this.sources;
    return (
      canOpen() &&
      (!warm() ||
        (!state.reconnecting() && state.phase() !== 'live' && state.phase() !== 'connecting'))
    );
  });

  async open(preferredMonitorId: number | null = null): Promise<void> {
    const { state, factory, canOpen, lockedRetry, linkLife, session } = this.sources;
    const parentSessionId = this.sources.parentSessionId();
    if (state.link || !factory || !canOpen() || !parentSessionId) return;
    if (this.sources.probing()) return;
    // A manual open starts over; an automatic one keeps its count (see `ScreenPageLockedRetry`).
    if (lockedRetry.scheduled) lockedRetry.cancel();
    linkLife.stopTrying();
    await session.open(factory, parentSessionId, preferredMonitorId);
  }

  /** Closes the screen and drops everything that would open it again by itself. */
  stop(): void {
    this.sources.background.forgetResume();
    this.sources.lockedRetry.cancel();
    this.sources.reconnection.cancel();
    this.sources.close();
  }

  /**
   * Closes the screen session and opens a new one on the same monitor, without leaving the tab: the way out of an image
   * that stopped coming or a session that failed, instead of going to the Mouse and back.
   */
  reconnect(): void {
    if (!this.sources.canOpen()) return;
    const monitor = this.sources.state.monitorId();
    this.stop();
    void this.open(monitor);
  }

  /**
   * A tap on the area without an image: asks again now, with the waits from the start. While the usual first try is still
   * within its time there is nothing better to ask for, and it goes on.
   */
  ask(): void {
    const { state, canOpen, approval, loadingLight } = this.sources;
    loadingLight.tapped();
    if (state.link && !loadingLight.unavailable()) return;
    const block = canOpen() ? state.failure() : approval.directBlock();
    if (block === 'device-pending' || block === 'device-unknown') void approval.retry();
    const monitor = state.monitorId();
    this.stop();
    if (canOpen()) {
      void this.open(monitor);
      return;
    }
    // The screen opens by itself when the channel is up.
    state.failure.set(null);
    state.phase.set('idle');
    this.sources.retryChannel();
  }
}
