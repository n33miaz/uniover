import { type Signal, computed, effect, signal } from '@angular/core';
import { type ScreenPhase } from '../data/screen-connection-state';

/** What the loading light reads from the page. */
export interface ScreenLoadingSources {
  readonly phase: Signal<ScreenPhase>;
  readonly hasFrame: Signal<boolean>;
  readonly autoResume: Signal<boolean>;
  readonly reopenBlock: Signal<unknown>;
  readonly idleNotice: Signal<unknown>;
  readonly canOpen: Signal<boolean>;
  readonly warm: Signal<boolean>;
  /** The pause (ms) between two laps of the light. */
  readonly sweepGapMs: Signal<number>;
  /** How long (ms) the warm screen waits for the direct channel with the light before it explains the wait. */
  readonly openingPatienceMs: Signal<number>;
}

/** The light that laps the screen area until the first image, and the "slow to open" state that replaces it. */
export class ScreenPageLoading {
  /** Between two laps the light's class comes off for `sweepGapMs`, so the next lap starts again. */
  readonly sweepResting = signal(false);
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  /** The wait for the direct channel went past `openingPatienceMs`. */
  private readonly waitedLong = signal(false);

  constructor(private readonly sources: ScreenLoadingSources) {}

  /** The loading light: opening, reopening after a lock, or (warm) waiting for the direct channel. */
  readonly loading = computed(() => {
    // A frame on show stays while a new session replaces the old one (renewal or reconnect): no light over it.
    if (this.sources.hasFrame()) return false;
    const phase = this.sources.phase();
    // A reopen that waits for the person (approve this phone) shows the reason and the button, not the light.
    if (this.sources.reopenBlock() !== null) return false;
    // The monitor list marks the session live, but the image is only there with the first frame.
    if (phase === 'connecting' || this.sources.autoResume() || phase === 'live') return true;
    return this.waitingDirect() && !this.waitedLong();
  });

  /** Warm, with nothing to tell yet: the page waits for the direct channel of the PC to come up and keeps trying. */
  private readonly waitingDirect = computed(
    () =>
      this.sources.warm() &&
      this.sources.phase() === 'idle' &&
      !this.sources.canOpen() &&
      this.sources.idleNotice() === null &&
      this.sources.reopenBlock() === null,
  );

  /** The wait went past `openingPatienceMs`: the light stops and the page says the screen is slow to open. */
  readonly slowOpen = computed(() => this.waitingDirect() && this.waitedLong());

  /** Counts the patience time while the page waits. Call it from an injection context. */
  watchPatience(): void {
    effect((onCleanup) => {
      if (!this.waitingDirect()) return;
      const timer = setTimeout(() => this.waitedLong.set(true), this.sources.openingPatienceMs());
      onCleanup(() => {
        clearTimeout(timer);
        this.waitedLong.set(false);
      });
    });
  }

  /** One lap of the light ended: rest a moment and, if the image is still on its way, lap again. */
  sweepLap(event: AnimationEvent): void {
    if (event.target !== event.currentTarget || !event.animationName.endsWith('ring-sweep-out'))
      return;
    this.sweepResting.set(true);
    if (this.sweepTimer !== null) clearTimeout(this.sweepTimer);
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      this.sweepResting.set(false);
    }, this.sources.sweepGapMs());
  }

  destroy(): void {
    if (this.sweepTimer !== null) clearTimeout(this.sweepTimer);
  }
}
