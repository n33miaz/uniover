import { DestroyRef, computed, effect, inject, untracked } from '@angular/core';
import type { ElementRef, Signal, WritableSignal } from '@angular/core';
import type { PcStore } from './data/pc-store';
import type { PcSwitchAway } from './input/switch-away';
import type { ScreenPage } from './pages/screen.page';
import type { PcPageOutlet } from './pc-page-outlet';

/** What the shell reads to hold or let go of the mouse or screen switch, and the height it measures. */
export interface PcPageSwitch {
  switchAway: PcSwitchAway;
  store: PcStore;
  doc: Document;
  outlet: PcPageOutlet;
  onScreen: Signal<boolean>;
  screenReady: Signal<boolean>;
  screenTyping: Signal<boolean>;
  screenLayer: Signal<ScreenPage | undefined>;
  landscape: Signal<boolean>;
  switchSlide: Signal<ElementRef<HTMLElement> | undefined>;
  switchFocused: Signal<boolean>;
  switchHeight: WritableSignal<number | null>;
  /** The sheets and windows of the shell that keep the switch in its place. */
  open: readonly Signal<boolean>[];
}

/**
 * Tells the switch away state what the shell knows: when the switch must stay, when the fingers move the mouse, when the
 * phone keyboard types and when to bring the switch back. Creates effects, so it is called in an injection context.
 */
export function watchPcSwitch(shell: PcPageSwitch): void {
  const { switchAway, store, doc, outlet, onScreen, screenLayer, switchHeight } = shell;
  const destroy = inject(DestroyRef);
  /** The phone keyboard types on the PC, in the tab on show: the switch and the bottom keys give their room. */
  const phoneTyping = computed(() => (onScreen() ? shell.screenTyping() : outlet.typing()));
  /** Something other than the mouse is in use: the switch keeps its place whatever the fingers do. */
  const switchNeeded = computed(
    () =>
      !shell.screenReady() ||
      !store.canSend() ||
      shell.landscape() ||
      shell.switchFocused() ||
      shell.open.some((open) => open()) ||
      (onScreen() ? (screenLayer()?.needsSwitch() ?? true) : outlet.needsSwitch()),
  );
  effect(() => {
    const needed = switchNeeded();
    untracked(() => switchAway.hold(needed));
  });
  // On the screen the fingers move the mouse only with the touchpad on.
  effect(() => {
    const moves = !onScreen() || (screenLayer()?.padOn() ?? false);
    untracked(() => switchAway.allowMoves(moves));
  });
  effect(() => {
    const typing = phoneTyping();
    untracked(() => switchAway.typing(typing));
  });
  // The other tab starts with the switch in its place.
  effect(() => {
    onScreen();
    untracked(() => switchAway.reset());
  });
  effect(() => {
    if (!switchAway.away()) return;
    const height = shell.switchSlide()?.nativeElement.getBoundingClientRect().height;
    if (height) untracked(() => switchHeight.set(height));
  });
  const show = () => switchAway.show();
  const onVisibility = () => {
    if (doc.visibilityState === 'hidden') show();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  doc.defaultView?.addEventListener('pagehide', show);
  destroy.onDestroy(() => {
    doc.removeEventListener('visibilitychange', onVisibility);
    doc.defaultView?.removeEventListener('pagehide', show);
    switchAway.reset();
  });
}
