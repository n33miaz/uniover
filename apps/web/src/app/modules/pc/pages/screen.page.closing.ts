import { type ScreenConnectionState, type ScreenPhase } from '../data/screen-connection-state';
import { type ScreenInput } from '../input/screen-input';
import { type ScreenPageLink } from './screen-page-link';
import { type ScreenPageLockedRetry } from './screen-page-locked-retry';
import { type ScreenPagePicture } from './screen-page-picture';
import { type ScreenPageReconnect } from './screen-page-reconnect';
import { type ScreenPageSession } from './screen-page-session';

/** The parts of the page that end with the session. */
export interface ScreenClosingSources {
  readonly state: ScreenConnectionState;
  readonly session: Pick<ScreenPageSession, 'close' | 'forgetImage'>;
  readonly lockedRetry: Pick<ScreenPageLockedRetry, 'start' | 'cancel'>;
  readonly reconnection: Pick<ScreenPageReconnect, 'cancel'>;
  readonly linkLife: Pick<ScreenPageLink, 'stopTrying'>;
  readonly screenInput: Pick<ScreenInput, 'settleTouch' | 'resetZoom' | 'notice'>;
  readonly picture: Pick<ScreenPagePicture, 'clear'>;
}

/** Closes the screen session and decides what stays on screen and which automatic attempts go on. */
export class ScreenPageClosing {
  constructor(private readonly sources: ScreenClosingSources) {}

  /**
   * Closes the screen session and moves to `next`. With `keepView` the last frame, the monitor list and the zoom stay on
   * screen for the session that replaces it (renewal, reconnect, back from the background).
   */
  finish(next: ScreenPhase, keepView = false): void {
    const { state, session, lockedRetry, reconnection, linkLife } = this.sources;
    const preferredMonitorId = state.monitorId();
    if (next !== 'locked' && next !== 'connecting') lockedRetry.cancel();
    if (next !== 'connecting' && next !== 'paused') reconnection.cancel();
    linkLife.stopTrying();
    // A session that dropped by itself moves to another phase, and keeps the time of its image.
    if (next === 'idle' || next === 'stopped') session.forgetImage();
    const link = state.link;
    if (!link) {
      if (next === 'idle' && state.phase() !== 'failed') this.clearView('idle');
      return;
    }
    session.close(link);
    if (keepView) state.phase.set(next);
    else this.clearView(next);
    if (next === 'locked') lockedRetry.start(preferredMonitorId);
  }

  /** Takes the last frame, the monitor list, the zoom and any pending touch off the screen and moves to `next`. */
  clearView(next: ScreenPhase): void {
    const { state, screenInput, picture } = this.sources;
    screenInput.settleTouch();
    screenInput.resetZoom();
    screenInput.notice.set(null);
    picture.clear();
    state.phase.set(next);
  }
}
