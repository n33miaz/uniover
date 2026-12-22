import { type Signal, computed, effect, signal, untracked } from '@angular/core';

/** What the zoom badge reads from the page. */
export interface ScreenZoomBadgeSources {
  /** Goes up with each pinch move; 0 until the first one. */
  readonly pinchTick: Signal<number>;
  readonly scale: Signal<number>;
  /** How long (ms) the value stays after the last pinch move. */
  readonly zoomBadgeMs: Signal<number>;
  readonly locale: string;
}

/** The zoom value on show over the image while the fingers pinch. */
export class ScreenPageZoomBadge {
  private readonly shown = signal(false);
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly format: Intl.NumberFormat;

  constructor(private readonly sources: ScreenZoomBadgeSources) {
    this.format = new Intl.NumberFormat(sources.locale, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    });
  }

  /** The text on show; `null` while the badge is hidden. */
  readonly text = computed(() =>
    this.shown() ? `${this.format.format(this.sources.scale())}x` : null,
  );

  /**
   * Each pinch move shows the zoom value; it goes away by itself `zoomBadgeMs` after the last one. Call it from an
   * injection context.
   */
  watchPinch(): void {
    effect(() => {
      if (this.sources.pinchTick() === 0) return;
      untracked(() => {
        this.shown.set(true);
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          this.timer = null;
          this.shown.set(false);
        }, this.sources.zoomBadgeMs());
      });
    });
  }

  destroy(): void {
    if (this.timer !== null) clearTimeout(this.timer);
  }
}
