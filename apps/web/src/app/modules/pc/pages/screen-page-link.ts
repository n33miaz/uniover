import { type Signal, effect, untracked } from '@angular/core';
import type { ClientTelemetry, TelemetryTransport } from '../../../core/telemetry/client-telemetry';
import {
  EXTEND_MS,
  EXTEND_RETRY_MS,
  EXTEND_TRIES,
  IMAGE_CHECK_MS,
  LIMIT_MARGIN_MS,
  PROCESS_LIMIT_MS,
  RENEW_RETRY_MS,
  RENEW_SWAP_LIMIT_MS,
  RENEW_TOUCH_WAITS,
  RENEW_TOUCH_WAIT_MS,
  SESSION_LIMIT_MS,
  TAP_RESEND_LIMIT_MS,
  type ScreenConnectionState,
  type ScreenLink,
  type ScreenPhase,
} from '../data/screen-connection-state';
import { extensionFailure } from '../data/screen-extension';
import {
  type ScreenFailureCause,
  offerFailureCause,
  retryableScreenFailure,
  screenFailureCode,
} from '../data/screen-failure';
import type { ScreenPageBackground } from './screen-page-background';
import { closingPhase } from './screen-page-helpers';
import type { ScreenPageLockedRetry } from './screen-page-locked-retry';
import type { ScreenPageReconnect } from './screen-page-reconnect';
import type { ScreenPageSession } from './screen-page-session';

/** What the open link reads from the page and how it moves the page on; each is read at the time of use. */
export interface ScreenLinkSources {
  readonly state: ScreenConnectionState;
  readonly session: Pick<ScreenPageSession, 'open' | 'dropStandby' | 'outlivesChannel' | 'samePc'>;
  readonly reconnection: Pick<
    ScreenPageReconnect,
    'schedule' | 'cancel' | 'planQuiet' | 'hurryQuiet' | 'stopQuiet' | 'stillTrying'
  >;
  readonly background: Pick<ScreenPageBackground, 'pauseIfHidden'>;
  readonly lockedRetry: Pick<ScreenPageLockedRetry, 'cancel'>;
  /** Asks the server for more time for an open session; resolves with how long it is good for (ms). */
  readonly requestExtension: (sessionId: string, parentSessionId: string) => Promise<number>;
  readonly telemetry: Pick<ClientTelemetry, 'record'>;
  /** `null` where the browser has no WebRTC. */
  readonly factory: (() => RTCPeerConnection) | null;
  /** The direct channel that carries the screen; `null` while it is away. */
  readonly parentSessionId: Signal<string | null>;
  /** The direct channel is being renewed. */
  readonly renewing: Signal<boolean>;
  readonly canOpen: Signal<boolean>;
  /** The account may still see the screen of this PC. */
  readonly allowed: Signal<boolean>;
  /** A finger is on the image. */
  readonly touching: () => boolean;
  /** Closes the session and moves to `next`; with `keepView` the last frame stays. */
  readonly finish: (next: ScreenPhase, keepView?: boolean) => void;
  /** Takes the last frame off the screen and moves to `next`. */
  readonly clearView: (next: ScreenPhase) => void;
}

/**
 * The life of the screen link after it opened: its renewal before the time limit on the PC, the change to a new direct
 * channel with the image held, and what each drop means (a notice, a pause, a reconnect or the state with the button).
 */
export class ScreenPageLink {
  /** Looks at the image while the direct channel is away. */
  private imageCheck: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly sources: ScreenLinkSources) {}

  /** Follows the permission and the direct channel under the screen. Call it from an injection context. */
  watch(): void {
    const { state, background, canOpen, allowed, parentSessionId, renewing } = this.sources;
    effect(() => {
      // Perdeu a permissão, o dono ou o canal direto do PC: a tela fecha.
      // Os sinais são lidos antes de `link` (que não é sinal) para o efeito sempre registrar a dependência.
      const open = canOpen();
      const permitted = allowed();
      const parent = parentSessionId();
      const swapping = renewing();
      const { link, standby } = state;
      const newest = standby ?? link;
      if (!newest) return;
      untracked(() => {
        if (!open) {
          // Hidden, a channel that went away is not a failure either: the return opens the screen again.
          if (link && permitted && background.pauseIfHidden()) return;
          if (link && permitted && this.rideOut(link)) return;
          this.fail(link ?? standby, this.unavailableCause());
        }
        // The channel was renewed (a drop leaves it without a session first): the screen follows it, keeping the image.
        else if (parent !== newest.parentSessionId) this.followChannel(link);
        // The renewal of the channel that explained the end of this session did not come to be.
        else if (link?.ended && !standby && !swapping) this.fail(link, 'channel-closed');
      });
    });
  }

  /**
   * The channel under the screen dropped, but the image has its own connection and still arrives: it stays, and follows the next
   * channel. `false` when it does not: the drop takes the usual path.
   */
  private rideOut(link: ScreenLink): boolean {
    const { state, session } = this.sources;
    clearTimeout(this.imageCheck);
    if (!session.outlivesChannel(link)) return false;
    // Whatever was opening behind it was opening on the channel that went away.
    session.dropStandby();
    this.imageCheck = setTimeout(() => {
      if (state.link !== link || !this.away()) return;
      if (!this.rideOut(link)) this.lost(link, 'direct-lost');
    }, IMAGE_CHECK_MS);
    return true;
  }

  private away(): boolean {
    return this.sources.parentSessionId() === null;
  }

  /** Opens a session behind what is on show (see `ScreenPageSession.open`). */
  openBehind(preferredMonitorId: number | null): void {
    const { factory, session } = this.sources;
    const parentSessionId = this.sources.parentSessionId();
    if (!factory || !parentSessionId) return;
    void session.open(factory, parentSessionId, preferredMonitorId, true);
  }

  /** Ends the quiet attempts, and the one that was opening with nothing on show. */
  stopTrying(): void {
    const { state, session, reconnection } = this.sources;
    reconnection.stopQuiet();
    if (!state.link) session.dropStandby();
  }

  /** Whether another session took the place of `before`, waiting a moment for a renewal in progress. */
  async renewedSince(before: ScreenLink | null): Promise<boolean> {
    const { state, renewing } = this.sources;
    const replacing = () => state.standby !== null || before?.ended === true || renewing();
    for (let waited = 0; state.link === before && replacing(); waited += 50) {
      if (waited >= TAP_RESEND_LIMIT_MS) return false;
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    return state.link !== null && state.link !== before;
  }

  /** A sessão caiu. Bloqueada, o PC avisa e fecha: é um aviso estável, não uma falha. */
  lost(link: ScreenLink, cause: ScreenFailureCause): void {
    const { state, background, renewing, finish } = this.sources;
    if (link === state.standby) {
      this.standbyFailed(cause);
      return;
    }
    if (state.link !== link || link.ended) return;
    // Hidden, the browser or the system may cut the session it keeps: nothing failed, the return opens a new one.
    if (background.pauseIfHidden()) return;
    const phase = closingPhase(state.viewState());
    if (phase === 'failed' && (state.standby || renewing())) this.holdImage(link);
    else if (phase === 'failed') this.fail(link, cause);
    else finish(phase);
  }

  /**
   * Encerra por falha e registra a causa. Uma sessão que já não é a ativa não registra nada, e `finish` a tira de cena: cada
   * sessão conta uma falha só. `link` é `null` quando não há sessão aberta (ela não chegou a existir ou acabou de ser fechada).
   */
  fail(
    link: ScreenLink | null,
    cause: ScreenFailureCause,
    transport: TelemetryTransport = 'direct',
  ): void {
    const { state, lockedRetry, telemetry, reconnection, finish } = this.sources;
    if (link && link === state.standby) {
      this.standbyFailed(cause);
      return;
    }
    if (link && state.link !== link) return;
    lockedRetry.cancel();
    telemetry.record({
      kind: 'command-failure',
      module: 'pc',
      code: screenFailureCode(cause),
      transport,
    });
    // Warm, a drop is replaced by itself with the last frame kept, until the attempts run out.
    if (reconnection.schedule(cause)) {
      if (link) finish('connecting', true);
      else state.phase.set('connecting');
      return;
    }
    this.giveUp(cause);
  }

  /** Ends in the state with the button; what was being reconnected goes on being tried behind it. */
  giveUp(cause: ScreenFailureCause): void {
    const { state, reconnection, finish, clearView } = this.sources;
    const again =
      (state.reconnecting() || reconnection.stillTrying()) && retryableScreenFailure(cause);
    reconnection.cancel();
    state.failure.set(cause);
    if (state.link) finish('failed');
    else clearView('failed');
    if (again) reconnection.planQuiet();
  }

  /** The server confirmed the session for `goodFor` ms from now: the page asks for more time well before the end. */
  confirmed(link: ScreenLink, goodFor = SESSION_LIMIT_MS): void {
    clearTimeout(link.renew);
    clearTimeout(link.limit);
    link.nearLimit = false;
    link.notExtended = 0;
    link.openedAt ??= Date.now();
    link.renew = setTimeout(() => void this.extend(link), Math.min(EXTEND_MS, goodFor / 2));
    link.limit = setTimeout(() => this.closeToLimit(link), goodFor - LIMIT_MARGIN_MS);
  }

  /**
   * Asks for more time for the session in use: the connection, the image and a finger on it stay as they are. While the server
   * or the PC is away it asks again inside the time that is left, and nothing is shown.
   */
  private async extend(link: ScreenLink): Promise<void> {
    if (!this.inUse(link) || link.sessionId === null) return;
    if (this.away()) {
      // The next channel asks for it at once.
      this.askAgain(link);
      return;
    }
    if (this.nearProcessEnd(link)) {
      this.renew(link);
      return;
    }
    const parentSessionId = link.parentSessionId;
    // The next channel asks for itself: what comes back for the one it replaced changes nothing.
    const present = () => this.inUse(link) && link.parentSessionId === parentSessionId;
    try {
      const goodFor = await this.sources.requestExtension(link.sessionId, parentSessionId);
      if (present()) this.confirmed(link, goodFor);
    } catch (error) {
      if (!present()) return;
      switch (extensionFailure(error)) {
        case 'refused': {
          const cause = offerFailureCause(error);
          this.fail(link, retryableScreenFailure(cause) ? 'access-lost' : cause, 'cloud');
          break;
        }
        case 'retry':
          link.notExtended = 0;
          this.askAgain(link);
          break;
        case 'unsupported':
          link.notExtended = (link.notExtended ?? 0) + 1;
          if (link.notExtended < EXTEND_TRIES) {
            this.askAgain(link);
            break;
          }
          link.offerOnly = true;
          if (link.nearLimit) this.renew(link);
      }
    }
  }

  /** A session that moved between channels may last longer than its process on the PC: another one opens behind it before that. */
  private nearProcessEnd(link: ScreenLink): boolean {
    const age = Date.now() - (link.openedAt ?? Date.now());
    return link.moved === true && age >= PROCESS_LIMIT_MS - SESSION_LIMIT_MS;
  }

  private askAgain(link: ScreenLink): void {
    link.renew = setTimeout(() => void this.extend(link), EXTEND_RETRY_MS);
  }

  private closeToLimit(link: ScreenLink): void {
    if (!this.inUse(link)) return;
    link.nearLimit = true;
    if (link.offerOnly) this.renew(link);
    // The PC ends a session nobody confirmed again without a word: the page counts the same time.
    else link.limit = setTimeout(() => this.unconfirmed(link), LIMIT_MARGIN_MS);
  }

  private unconfirmed(link: ScreenLink): void {
    if (!link.offerOnly) this.lost(link, 'channel-closed');
  }

  /** The session on show, not one the PC ended or that another replaced. */
  private inUse(link: ScreenLink): boolean {
    return this.sources.state.link === link && !link.ended;
  }

  /** Fim normal da sessão de tela (90 s) onde ela não pode ser estendida: abre outra por trás desta, que só fecha depois de a nova pintar. */
  renew(link: ScreenLink): void {
    const { state, background, canOpen, renewing, touching } = this.sources;
    if (state.link !== link || link.ended || state.standby) return;
    // Hidden, there is nothing to renew for: the session closes and the return opens a new one.
    if (background.pauseIfHidden()) return;
    if (!canOpen()) {
      // With the image still arriving, the next channel renews it.
      if (!this.sources.allowed() || !this.rideOut(link)) this.fail(link, this.unavailableCause());
      return;
    }
    // A touch in progress ends first: the PC lets go of a drag when it changes sessions.
    const waits = link.touchWaits ?? 0;
    if ((touching() || renewing()) && waits < RENEW_TOUCH_WAITS) {
      link.touchWaits = waits + 1;
      link.renew = setTimeout(() => this.renew(link), RENEW_TOUCH_WAIT_MS);
      return;
    }
    this.openBehind(state.monitorId());
  }

  /** The PC ended the session in use because its replacement is opening: the image stays, for a limited time. */
  private holdImage(link: ScreenLink): void {
    link.ended = true;
    link.loop.stop();
    clearTimeout(link.renew);
    clearTimeout(link.watchdog);
    const standby = this.sources.state.standby;
    if (!standby) return;
    clearTimeout(standby.watchdog);
    standby.watchdog = setTimeout(() => this.lost(standby, 'start-timeout'), RENEW_SWAP_LIMIT_MS);
  }

  /**
   * There is a new channel under the screen. When the PC keeps the session, it goes on as it is and only asks for time under the
   * new channel; otherwise the PC ended it, and another one opens on the new channel. On another PC nothing of the last one stays.
   */
  private followChannel(link: ScreenLink | null): void {
    const { state, session, reconnection, background } = this.sources;
    session.dropStandby();
    if (!link) {
      reconnection.hurryQuiet();
      return;
    }
    const parentSessionId = this.sources.parentSessionId();
    const kept = parentSessionId !== null && session.outlivesChannel(link);
    const samePc = parentSessionId === null ? null : session.samePc(link, parentSessionId);
    // A kept image goes on only on a channel known to be of its PC.
    const moved = samePc === false || (kept && samePc === null);
    if (background.pauseIfHidden()) {
      if (moved) this.sources.clearView('paused');
      return;
    }
    if (moved && parentSessionId !== null) {
      this.changePc(parentSessionId);
      return;
    }
    if (parentSessionId !== null && kept) {
      clearTimeout(this.imageCheck);
      clearTimeout(link.renew);
      link.parentSessionId = parentSessionId;
      link.moved = true;
      if (link.offerOnly) this.renew(link);
      else void this.extend(link);
      return;
    }
    this.openBehind(state.monitorId());
    this.holdImage(link);
  }

  /** The next channel is of another PC: the image goes at once, or a touch on it would land there, and its screen opens. */
  private changePc(parentSessionId: string): void {
    const { factory, session, finish } = this.sources;
    clearTimeout(this.imageCheck);
    finish('connecting');
    if (factory) void session.open(factory, parentSessionId, null);
  }

  /** The session opened behind failed: with the one in use alive nobody notices, and it is tried again. */
  private standbyFailed(cause: ScreenFailureCause): void {
    const { state, session, reconnection } = this.sources;
    session.dropStandby();
    const link = state.link;
    if (!link) {
      if (retryableScreenFailure(cause)) reconnection.planQuiet();
      else {
        this.stopTrying();
        state.failure.set(cause);
      }
      return;
    }
    if (link.ended || !retryableScreenFailure(cause)) this.fail(link, cause);
    else link.renew = setTimeout(() => this.renew(link), RENEW_RETRY_MS);
  }

  private unavailableCause(): ScreenFailureCause {
    return this.sources.allowed() ? 'direct-lost' : 'access-lost';
  }
}
