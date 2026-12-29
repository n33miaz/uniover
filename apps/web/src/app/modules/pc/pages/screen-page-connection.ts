import type { Signal } from '@angular/core';
import type { DirectChannel, DirectSignaling } from '../../../core/direct/direct-channel';
import type { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import type { ScreenConnectionState } from '../data/screen-connection-state';
import type { PcScreenAccess } from '../data/screen-access';
import type { ScreenExtension } from '../data/screen-extension';
import type { ScreenInput } from '../input/screen-input';
import type { ScreenPageApproval } from './screen-page-approval';
import { ScreenPageBackground } from './screen-page-background';
import { ScreenPageLink } from './screen-page-link';
import type { ScreenPageLoading } from './screen-page-loading';
import { ScreenPageLockedRetry } from './screen-page-locked-retry';
import { ScreenPageOpening } from './screen-page-opening';
import type { ScreenPagePicture } from './screen-page-picture';
import { ScreenPageReconnect } from './screen-page-reconnect';
import { ScreenPageSession } from './screen-page-session';
import { ScreenPageClosing } from './screen.page.closing';

/** What the life of the session depends on; each item is read on the spot, without a copy. */
export interface ScreenConnectionSources {
  readonly doc: Document;
  readonly state: ScreenConnectionState;
  readonly access: PcScreenAccess;
  readonly direct: DirectChannel;
  readonly signaling: DirectSignaling;
  readonly extension: ScreenExtension;
  readonly telemetry: ClientTelemetry;
  readonly factory: (() => RTCPeerConnection) | null;
  readonly canOpen: Signal<boolean>;
  readonly warm: Signal<boolean>;
  readonly active: Signal<boolean>;
  readonly hiddenGraceMs: Signal<number>;
  readonly reconnectDelaysMs: Signal<readonly number[]>;
  readonly reconnectLimitMs: Signal<number>;
  readonly quietRetryMs: Signal<number>;
  readonly probing: Signal<boolean>;
  readonly picture: ScreenPagePicture;
  readonly screenInput: ScreenInput;
  readonly approval: ScreenPageApproval;
  readonly loadingLight: ScreenPageLoading;
  readonly open: (monitorId: number | null) => void;
}

export interface ScreenPageConnection {
  readonly lockedRetry: ScreenPageLockedRetry;
  readonly background: ScreenPageBackground;
  readonly reconnection: ScreenPageReconnect;
  readonly session: ScreenPageSession;
  readonly linkLife: ScreenPageLink;
  readonly closing: ScreenPageClosing;
  readonly opening: ScreenPageOpening;
}

/** Wires what opens, renews, recovers and closes the screen session. Call it in an injection context. */
export function createScreenPageConnection(sources: ScreenConnectionSources): ScreenPageConnection {
  /** Reopens the screen by itself while the PC stays on the Windows secure desktop. */
  const lockedRetry = new ScreenPageLockedRetry({
    autoResume: sources.state.autoResume,
    canOpen: () => sources.canOpen(),
    stillLocked: () => !sources.state.link && sources.state.phase() === 'locked',
    reopen: (monitorId) => sources.open(monitorId),
  });
  /** Pauses, closes and reopens the session as the page is hidden, comes back or goes away. */
  const background = new ScreenPageBackground({
    doc: sources.doc,
    state: sources.state,
    canOpen: sources.canOpen,
    graceMs: sources.hiddenGraceMs,
    lockedRetry,
    cancelReconnect: () => reconnection.cancel(),
    close: (next, keepView) => closing.finish(next, keepView),
    reopen: (monitorId) => sources.open(monitorId),
    reconnect: (): boolean => sources.access.allowed() && reconnection.schedule('direct-lost'),
  });
  /** Opens the screen again after a drop, for as long as it takes. */
  const reconnection = new ScreenPageReconnect({
    state: sources.state,
    canOpen: sources.canOpen,
    visible: background.visible,
    leaving: background.leaving,
    probing: sources.probing,
    warm: sources.warm,
    delaysMs: sources.reconnectDelaysMs,
    limitMs: sources.reconnectLimitMs,
    quietRetryMs: sources.quietRetryMs,
    reopen: (monitorId) => sources.open(monitorId),
    openBehind: (monitorId) => linkLife.openBehind(monitorId),
    giveUp: (cause) => linkLife.giveUp(cause),
  });
  const session = new ScreenPageSession({
    state: sources.state,
    signaling: sources.signaling,
    current: sources.picture.current,
    visible: background.visible,
    active: () => sources.active(),
    blocks: () => sources.access.blocks(),
    resetView: () => {
      sources.screenInput.settleTouch();
      sources.screenInput.resetZoom();
    },
    paint: (link, frame, view) => sources.picture.paint(link, frame, view),
    lost: (link, cause) => linkLife.lost(link, cause),
    fail: (link, cause, transport) => linkLife.fail(link, cause, transport),
    accepted: (link) => linkLife.confirmed(link),
    stopped: () => closing.finish('stopped'),
  });
  /** Renews the open session, follows the direct channel under it and decides what each drop means. */
  const linkLife: ScreenPageLink = new ScreenPageLink({
    state: sources.state,
    session,
    reconnection,
    background,
    lockedRetry,
    requestExtension: (sessionId, parent) => sources.extension.extend(sessionId, parent),
    telemetry: sources.telemetry,
    factory: sources.factory,
    parentSessionId: sources.direct.pcSessionId,
    renewing: sources.direct.renewing,
    canOpen: sources.canOpen,
    allowed: sources.access.allowed,
    touching: () => sources.screenInput.touching,
    finish: (next, keepView) => closing.finish(next, keepView),
    clearView: (next) => closing.clearView(next),
  });
  /** Closes the session and decides what stays on screen after it. */
  const closing: ScreenPageClosing = new ScreenPageClosing({
    state: sources.state,
    session,
    lockedRetry,
    reconnection,
    linkLife,
    screenInput: sources.screenInput,
    picture: sources.picture,
  });
  /** Opens the session on request and closes it for good. */
  const opening = new ScreenPageOpening({
    state: sources.state,
    canOpen: sources.canOpen,
    warm: sources.warm,
    factory: sources.factory,
    parentSessionId: sources.direct.pcSessionId,
    probing: sources.probing,
    approval: sources.approval,
    lockedRetry,
    reconnection,
    background,
    loadingLight: sources.loadingLight,
    session,
    linkLife,
    retryChannel: () => sources.direct.retryNow(),
    close: () => closing.finish('idle'),
  });
  return { lockedRetry, background, reconnection, session, linkLife, closing, opening };
}
