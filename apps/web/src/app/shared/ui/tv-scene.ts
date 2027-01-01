import { Component, computed, input } from '@angular/core';

/**
 * What the big TV shows. `preview` is the request before it is sent and `allow` the one waiting for OK on the remote; `done`
 * is the accept. Pairing adds the `search` for the TV, its `code` and the `link` with it. The others are problems: only some
 * accounts may (`locked`), nobody answered (`silent`), the TV is `off`, the PC needs an `update`, the time
 * `expired`, or it `failed`.
 */
export type TvSceneName =
  | 'preview'
  | 'search'
  | 'code'
  | 'link'
  | 'allow'
  | 'done'
  | 'silent'
  | 'off'
  | 'update'
  | 'expired'
  | 'failed'
  | 'locked';

/** Where the TV stands: in the `middle`, at the `top` (room for something below it) or `small` (room for a text). */
export type TvScenePose = 'middle' | 'top' | 'small';

/** The drawing on the screen of the TV, in the stroke of the icons of the app (24 grid). */
const MARKS: readonly { readonly scene: TvSceneName; readonly path: string }[] = [
  { scene: 'done', path: 'M5 12.5l4.5 4.5L19 7.5' },
  {
    scene: 'search',
    path: 'M2 9a15 15 0 0 1 20 0 M5.5 12.5a10 10 0 0 1 13 0 M9 16a5 5 0 0 1 6 0 M12 19.5h.01',
  },
  { scene: 'silent', path: 'M2.5 12H7 M17 12h4.5 M9.5 9.5l5 5 M14.5 9.5l-5 5' },
  { scene: 'update', path: 'M12 16V5 M7 10l5-5 5 5 M6 20h12' },
  { scene: 'expired', path: 'M12 4a8 8 0 1 1 0 16a8 8 0 0 1 0-16z M12 8v4.3l2.8 1.7' },
  { scene: 'failed', path: 'M12 5v8.5 M12 18.5v.1' },
  {
    scene: 'locked',
    path: 'M7.5 11h9a2.5 2.5 0 0 1 2.5 2.5v4a2.5 2.5 0 0 1-2.5 2.5h-9A2.5 2.5 0 0 1 5 17.5v-4A2.5 2.5 0 0 1 7.5 11z M8 11V8a4 4 0 0 1 8 0v3',
  },
];

/** The time left is a line around the TV made of pieces: each one fades when its time is over. */
const PIECES = 36;
const PIECE = 100 / PIECES;

/** Where each piece of the party of the end goes, around the TV. */
const BITS = Array.from({ length: 14 }, (_, at) => {
  const angle = (at / 14) * 2 * Math.PI;
  return {
    x: `${Math.round(Math.cos(angle) * 175)}px`,
    y: `${Math.round(Math.sin(angle) * 118)}px`,
  };
});

/**
 * A big TV and what happens on it: only a picture, the words around it say everything. Every part is always there and only
 * moves or fades, so the TV is one element from the first scene to the last. `--tv-scene-scale` (1) changes its size.
 */
@Component({
  selector: 'app-tv-scene',
  templateUrl: './tv-scene.html',
  styleUrls: ['./tv-drawing.css', './tv-scene.css'],
  host: { 'aria-hidden': 'true', '[attr.data-scene]': 'scene()', '[attr.data-pose]': 'pose()' },
})
export class TvScene {
  readonly scene = input.required<TvSceneName>();
  readonly pose = input<TvScenePose>('middle');
  /** How much of the time to accept on the TV, or of its code, is left, from 1 to 0. */
  readonly left = input(1);

  protected readonly marks = MARKS;
  protected readonly bits = BITS;
  protected readonly dash = `${PIECE + 0.1} 100`;
  private readonly starts = Array.from({ length: PIECES }, (_, at) => at / PIECES);
  protected readonly pieces = computed(() =>
    this.starts.map((start) => ({ offset: -start * 100, gone: start >= this.left() })),
  );
}
