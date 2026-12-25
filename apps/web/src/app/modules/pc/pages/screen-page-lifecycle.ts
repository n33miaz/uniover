import { DestroyRef, type ElementRef, type Signal, effect, inject, untracked } from '@angular/core';
import { PcChoice } from '../../../core/direct/pc-choice';
import { registerUnsavedWork } from '../../../core/pwa/unsaved-work';
import { ScreenWakeLock } from '../../../shared/input/screen-wake-lock';
import type { PcPrefs } from '../data/pc-prefs';
import { QUIET_RETRY_MS, type ScreenConnectionState } from '../data/screen-connection-state';
import type { PcScreenProbeLease } from '../data/screen-probe-lease';
import type { ScreenInput } from '../input/screen-input';
import type { ScreenPageApproval } from './screen-page-approval';
import type { ScreenPageBackground } from './screen-page-background';
import type { ScreenPageChrome } from './screen-page-chrome';
import type { ScreenPageLink } from './screen-page-link';
import type { ScreenPageLoading } from './screen-page-loading';
import type { ScreenPageLockedRetry } from './screen-page-locked-retry';
import type { ScreenPageReconnect } from './screen-page-reconnect';
import type { ScreenPageZoomBadge } from './screen-page-zoom-badge';

/** What the lifecycle of the screen page reads, and the parts of the page it drives. */
export interface ScreenLifecycleSources {
  readonly doc: Document;
  readonly state: ScreenConnectionState;
  readonly accountId: Signal<unknown>;
  readonly stage: Signal<ElementRef<HTMLElement> | undefined>;
  readonly frame: Signal<ElementRef<HTMLElement> | undefined>;
  readonly warm: Signal<boolean>;
  readonly active: Signal<boolean>;
  readonly canOpen: Signal<boolean>;
  readonly prefs: PcPrefs;
  readonly probeLease: PcScreenProbeLease;
  readonly screenInput: ScreenInput;
  readonly approval: ScreenPageApproval;
  readonly chrome: ScreenPageChrome;
  readonly lockedRetry: ScreenPageLockedRetry;
  readonly reconnection: ScreenPageReconnect;
  readonly background: ScreenPageBackground;
  readonly linkLife: ScreenPageLink;
  readonly loadingLight: ScreenPageLoading;
  readonly pinchZoom: ScreenPageZoomBadge;
  /** The server or the PC refused the direct channel: asking for it again waits for the person. */
  readonly channelRefused: () => boolean;
  /** Asks for the direct channel now. */
  readonly retryChannel: () => void;
  readonly open: () => void;
  readonly stop: () => void;
  /** Closes the session and goes back to idle, without touching the pending retries. */
  readonly close: () => void;
  /** Ends whatever is modal or full screen in the hidden layer. */
  readonly hideLayer: () => void;
}

/**
 * Wires the screen page to what happens around it (another account or PC, resize, probe, warm opening, wake lock,
 * full screen) and undoes it when the page is destroyed. Call it from the page constructor (injection context).
 */
export function watchScreenLifecycle(sources: ScreenLifecycleSources): void {
  const { doc, state, chrome, screenInput, background } = sources;
  const wakeLock = new ScreenWakeLock(doc);
  // The picture on show is a session in use: an app update waits until it stops (hiding the page pauses it).
  registerUnsavedWork(() => state.phase() === 'live' && state.hasFrame(), 'live');
  // Another PC: the session closes on its own terms, before the channel that carries it goes.
  inject(DestroyRef).onDestroy(inject(PcChoice).onLeave(() => sources.stop()));
  let account = sources.accountId();
  effect(() => {
    const current = sources.accountId();
    if (current === account) return;
    account = current;
    untracked(() => {
      sources.lockedRetry.cancel();
      sources.reconnection.cancel();
      sources.close();
      chrome.leaveFullscreen();
      state.phase.set('idle');
      state.viewState.set('ok');
      state.failure.set(null);
      screenInput.notice.set(null);
      sources.approval.reset();
    });
  });
  // The stage or the frame changes size (device rotation, browser bar, bottom keys): zoom and offset are adjusted and
  // applied right away, so the next touch uses the same transform as the image on screen.
  effect((onCleanup) => {
    const stage = sources.stage()?.nativeElement;
    const frame = sources.frame()?.nativeElement;
    if (!stage || !frame || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => screenInput.syncStage());
    observer.observe(stage);
    observer.observe(frame);
    onCleanup(() => observer.disconnect());
  });
  sources.linkLife.watch();
  // The PC keeps one screen session per phone: while the owner's latency probe holds it, this one closes on its own terms
  // (instead of being replaced on the PC and showing a failure) and, warm, opens again when the probe ends.
  effect(() => {
    if (sources.probeLease.probing()) untracked(() => sources.stop());
  });
  // Warm: the screen opens as soon as it can, without a tap (what follows a failure is up to the reconnect, and a stop on
  // the PC waits for a tap).
  effect(() => {
    if (
      sources.warm() &&
      sources.canOpen() &&
      state.phase() === 'idle' &&
      !sources.probeLease.probing() &&
      !background.leaving()
    )
      untracked(() => sources.open());
  });
  sources.reconnection.watch();
  background.watch();
  // Still locked, with no attempt under way (the channel went away with the lock, for instance): asks once it can.
  effect(() => {
    if (
      state.phase() === 'locked' &&
      sources.canOpen() &&
      background.visible() &&
      !background.leaving() &&
      !state.autoResume()
    )
      untracked(() => sources.lockedRetry.resume());
  });
  // The direct channel waits up to a minute between its own attempts: with the screen on show it is asked for sooner.
  const channelWanted = () =>
    sources.warm() &&
    !sources.canOpen() &&
    background.visible() &&
    !background.leaving() &&
    !sources.channelRefused();
  effect((onCleanup) => {
    if (!channelWanted()) return;
    const timer = setInterval(() => sources.retryChannel(), QUIET_RETRY_MS);
    onCleanup(() => clearInterval(timer));
  });
  const online = () => {
    if (channelWanted()) sources.retryChannel();
    sources.reconnection.hurry();
    if (state.autoResume() && state.phase() === 'locked') sources.lockedRetry.resume();
  };
  doc.defaultView?.addEventListener('online', online);
  // Shown again: the next frame is asked now instead of at the slow pace.
  effect(() => {
    if (sources.active()) untracked(() => state.link?.loop.restart());
    // Left the screen: the layer is only hidden, so whatever would still block or cover the page goes away now.
    else untracked(() => sources.hideLayer());
  });
  // The phone stays on while the PC screen is on show, including the renewal and the reconnect that keep the picture.
  effect(() => {
    const showing =
      state.phase() === 'live' ||
      (state.hasFrame() && (state.reconnecting() || state.phase() === 'connecting'));
    if (showing && sources.active() && sources.prefs.keepAwake()) wakeLock.start();
    else wakeLock.stop();
  });
  sources.loadingLight.watchPatience();
  // Esc, the Android back button or the browser itself end the API full screen: the button follows.
  const fullscreenChange = () => chrome.syncFullscreenChange();
  doc.addEventListener('fullscreenchange', fullscreenChange);
  doc.addEventListener('webkitfullscreenchange', fullscreenChange);
  sources.pinchZoom.watchPinch();
  inject(DestroyRef).onDestroy(() => {
    wakeLock.stop();
    sources.loadingLight.destroy();
    sources.pinchZoom.destroy();
    doc.defaultView?.removeEventListener('online', online);
    doc.removeEventListener('fullscreenchange', fullscreenChange);
    doc.removeEventListener('webkitfullscreenchange', fullscreenChange);
    // Leaving the page ends the full screen (the API one would stay bound to an element that no longer exists).
    chrome.leaveFullscreen();
    background.destroy();
  });
}
