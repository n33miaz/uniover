import { type Signal, computed, effect, signal } from '@angular/core';
import { type ScreenPhase } from '../data/screen-connection-state';

/** What the area without an image reads from the page. */
export interface ScreenLoadingSources {
  readonly phase: Signal<ScreenPhase>;
  readonly hasFrame: Signal<boolean>;
  readonly autoResume: Signal<boolean>;
  readonly reconnecting: Signal<boolean>;
  /** The refusal written under the area. */
  readonly refusal: Signal<string | null>;
  readonly canOpen: Signal<boolean>;
  readonly warm: Signal<boolean>;
  readonly reducedMotion: Signal<boolean>;
  /** The pause (ms) between two laps of the light. */
  readonly sweepGapMs: Signal<number>;
  /** How long (ms) the first image may take with only the light on show. */
  readonly openingPatienceMs: Signal<number>;
}

/** The area while it has no image: the light that laps its border and, when the image does not open, the icon. */
export class ScreenPageLoading {
  /** Between two laps the light's class comes off for `sweepGapMs`, so the next lap starts again. */
  private readonly resting = signal(false);
  private sweepTimer: ReturnType<typeof setTimeout> | null = null;
  /** Laps still to end because of a tap: the one that starts with it, after the one in progress if there is one. */
  private readonly owed = signal(0);
  private readonly late = signal(false);

  constructor(private readonly sources: ScreenLoadingSources) {}

  private readonly failed = computed(() => {
    const phase = this.sources.phase();
    return (
      phase === 'failed' ||
      phase === 'stopped' ||
      phase === 'locked' ||
      this.sources.reconnecting() ||
      this.sources.refusal() !== null
    );
  });

  /** The first try failed or took too long: the icon stays until an image comes. */
  readonly unavailable = computed(() => !this.sources.hasFrame() && (this.late() || this.failed()));

  /** The light is on: a session is being opened or, until the icon shows, waited for. */
  readonly lit = computed(() => {
    const { hasFrame, phase, autoResume, warm, canOpen } = this.sources;
    if (hasFrame()) return false;
    if (phase() === 'connecting' || phase() === 'live') return true;
    return !this.unavailable() && (autoResume() || (warm() && phase() === 'idle' && !canOpen()));
  });

  /** The light is in a lap. */
  readonly sweeping = computed(() => !this.resting() && (this.lit() || this.owed() > 0));

  /** The area is there: no image yet, or the lap of a tap still going round the image that came. */
  readonly shown = computed(() => !this.sources.hasFrame() || this.owed() > 0);

  /** For a screen reader only; empty while the image or the refusal under the area says it. */
  readonly status = computed(() => {
    if (this.sources.hasFrame() || this.sources.refusal() !== null) return '';
    if (this.sources.phase() === 'stopped') {
      return $localize`:@@pc.screen.stopped:A tela foi encerrada no PC.`;
    }
    return this.unavailable()
      ? $localize`:@@pc.screen.still-trying:A tela do PC não abriu. O app continua tentando.`
      : $localize`:@@pc.screen.loading:Abrindo a tela do PC`;
  });

  /** Counts the patience time while there is no image. Call it from an injection context. */
  watchPatience(): void {
    effect((onCleanup) => {
      if (this.sources.hasFrame() || this.failed()) {
        this.late.set(!this.sources.hasFrame());
        return;
      }
      const timer = setTimeout(() => this.late.set(true), this.sources.openingPatienceMs());
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** A tap on the area: at least one whole lap answers it, whatever comes of the request. */
  tapped(): void {
    if (!this.sources.reducedMotion()) this.owed.set(this.sweeping() ? 2 : 1);
  }

  /** One lap of the light ended: rest a moment and, if the image is still on its way, lap again. */
  sweepLap(event: AnimationEvent): void {
    if (event.target !== event.currentTarget || !event.animationName.endsWith('ring-sweep-out'))
      return;
    this.owed.update((laps) => Math.max(0, laps - 1));
    this.resting.set(true);
    if (this.sweepTimer !== null) clearTimeout(this.sweepTimer);
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null;
      this.resting.set(false);
    }, this.sources.sweepGapMs());
  }

  destroy(): void {
    if (this.sweepTimer !== null) clearTimeout(this.sweepTimer);
  }
}
