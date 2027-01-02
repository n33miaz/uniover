import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';

export type SetupScene = 'brand' | 'app';

interface Film {
  /** How long each beat stays, in ms: the first is the drawing at rest, the last its end. Then it starts again. */
  readonly beats: readonly number[];
  /** Where the finger is at each beat, on the grid of the drawing; nothing where it is away. */
  readonly finger: readonly (string | null)[];
}

const FILMS: Partial<Record<SetupScene, Film>> = {
  app: {
    beats: [700, 1700, 1100, 1100, 1200, 2600],
    finger: [null, '160px, 96px', null, '96px, 193px', '196px, 227px', null],
  },
};

/**
 * What is drawn above the words of each step: only a picture, the words say everything. Each drawing plays what to touch, in
 * order, beat by beat. The host keeps a class for each beat reached (`b1`, `b2`), and the template marks the present one.
 * With reduced motion it shows the last beat and stays there.
 */
@Component({
  selector: 'app-climate-setup-scene',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './climate-setup-scene.html',
  styleUrl: './climate-setup-scene.css',
  host: {
    'aria-hidden': 'true',
    '[attr.data-scene]': 'scene()',
    '[class]': 'reached()',
    '[class.missing]': 'missing()',
  },
})
export class ClimateSetupScene {
  private readonly motion = inject(PrefersReducedMotion);

  readonly scene = input.required<SetupScene>();
  /** The terms of the maker were not accepted: the drawing starts where they are. */
  readonly missing = input(false);

  private readonly film = computed(() => FILMS[this.scene()]);
  private readonly last = computed(() => (this.film()?.beats.length ?? 1) - 1);
  protected readonly beat = linkedSignal(() => {
    if (this.motion.reduced()) return this.last();
    return this.scene() === 'app' && this.missing() ? 2 : 0;
  });
  protected readonly finger = computed(() => this.film()?.finger[this.beat()]);
  protected readonly reached = computed(() =>
    Array.from({ length: this.beat() }, (_, at) => `b${at + 1}`).join(' '),
  );

  constructor() {
    effect((onCleanup) => {
      const film = this.film();
      const beat = this.beat();
      if (!film || this.motion.reduced()) return;
      const timer = setTimeout(
        () => this.beat.set(beat === this.last() ? 0 : beat + 1),
        film.beats[beat],
      );
      onCleanup(() => clearTimeout(timer));
    });
  }
}
