import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import type { ClimateMode } from './climate-types';

/** How many particles there are in the strongest wind; never more than this at once. */
export const AMOUNT = 22;
/** How many seconds one takes to cross the ring in a middle wind. */
const CROSSING_S = 9;

/** The fade of the layer (`climate-air.css`), and how long a touch is felt. */
const FADE_MS = 160;
const STIR_MS = 700;

/** Spread by the golden ratio: even, without a pattern, and the same every time. */
const spread = (at: number, by: number) => (at * by) % 1;
const GRAINS = Array.from({ length: AMOUNT }, (_, at) => {
  const seconds = CROSSING_S * (0.8 + 0.6 * spread(at + 1, 0.7549));
  return {
    at,
    left: `${8 + 84 * spread(at + 1, 0.618)}%`,
    top: `${8 + 84 * spread(at + 1, 0.3247)}%`,
    size: `${4 + 5 * spread(at + 1, 0.5698)}px`,
    seconds: `${seconds}s`,
    delay: `${-seconds * spread(at + 1, 0.4302)}s`,
  };
});

/**
 * The air behind the ring: a few slow particles that go the way of the mode, more and faster in a stronger wind. The style
 * sheet moves them (`transform` and `opacity` only); here is only how many there are and how fast they go. Not running,
 * there is nothing in the page.
 */
@Component({
  selector: 'app-climate-air',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'aria-hidden': 'true',
    '[attr.data-mood]': 'drawn()',
    '[class.shown]': 'wanted() !== null && wanted() === drawn()',
  },
  template: `
    @if (drawn()) {
      @for (grain of grains; track grain.at) {
        <i
          [class.rest]="grain.at >= count()"
          [style.left]="grain.left"
          [style.top]="grain.top"
          [style.--size]="grain.size"
          [style.--seconds]="grain.seconds"
          [style.--delay]="grain.delay"
        ></i>
      }
    }
  `,
  styleUrls: ['./climate-mood.css', './climate-air.css'],
})
export class ClimateAir {
  readonly mode = input.required<ClimateMode | null>();
  /** The wind, from 0 to 1. */
  readonly strength = input(0.5);
  readonly running = input(false);

  private readonly layer = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly still = inject(PrefersReducedMotion).reduced;
  private readonly stirred = signal(false);
  private calm?: ReturnType<typeof setTimeout>;

  protected readonly grains = GRAINS;
  protected readonly wanted = computed(() =>
    this.running() && !this.still() ? (this.mode() ?? 'auto') : null,
  );
  /** What is in the page: another mode, or none, only comes after the fade of this one. */
  protected readonly drawn = signal<ClimateMode | null>(null);
  protected readonly count = computed(() => Math.round(AMOUNT * (0.45 + 0.55 * this.strength())));
  private readonly rate = computed(
    () => (0.7 + 0.8 * this.strength()) * (this.stirred() ? 2.2 : 1),
  );

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.calm));
    effect((onCleanup) => {
      const wanted = this.wanted();
      const fade = setTimeout(() => this.drawn.set(wanted), this.still() ? 0 : FADE_MS);
      onCleanup(() => clearTimeout(fade));
    });
    let wind: number | undefined;
    effect(() => {
      const now = this.strength();
      if (wind !== undefined && wind !== now) this.stir();
      wind = now;
    });
    // A new rate, unlike a new duration, keeps each particle where it is.
    afterRenderEffect(() => {
      this.drawn();
      const rate = this.rate();
      const moving = this.layer.getAnimations?.({ subtree: true }) ?? [];
      for (const one of moving) if (one instanceof CSSAnimation) one.updatePlaybackRate(rate);
    });
  }

  /** A touch, or another wind, is felt for a moment. */
  stir(): void {
    clearTimeout(this.calm);
    this.stirred.set(true);
    this.calm = setTimeout(() => this.stirred.set(false), STIR_MS);
  }
}
