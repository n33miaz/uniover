import { Component, computed, input } from '@angular/core';
import { TvIcon } from '../../../shared/ui/tv-icon';

/** The phone or the PC that connects the TV, in the stroke of the icons of the app. */
@Component({
  selector: 'app-tv-add-device',
  template: `
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path [attr.d]="phone() ? PHONE : PC" />
    </svg>
  `,
  styles: ':host { display: inline-flex; width: 1.5rem; height: 1.5rem; }',
})
export class TvAddDevice {
  readonly phone = input.required<boolean>();
  protected readonly PHONE =
    'M9.5 2.5h5A2.5 2.5 0 0 1 17 5v14a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 19V5a2.5 2.5 0 0 1 2.5-2.5z M11 18.2h2';
  protected readonly PC =
    'M4.5 4h15a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M8.5 20.5h7 M12 16.5v4';
}

/**
 * What is drawn above the words of each screen. `search`, `found` and `quiet` show who searches (waves leave it, it shrinks
 * to give room to the TVs, it does not answer); `all` and `swap` are drawings of their own; the others are the big TV.
 */
export type AddScene =
  | 'search'
  | 'found'
  | 'quiet'
  | 'all'
  | 'swap'
  | 'off'
  | 'allow'
  | 'code'
  | 'link'
  | 'refused'
  | 'locked'
  | 'done';

/** Where each piece of the party of the end goes, around the TV. */
const BITS = Array.from({ length: 14 }, (_, at) => {
  const angle = (at / 14) * 2 * Math.PI;
  return {
    x: `${Math.round(Math.cos(angle) * 175)}px`,
    y: `${Math.round(Math.sin(angle) * 118)}px`,
  };
});

/**
 * The drawing of "Conectar nova TV": only a picture, the words around it say everything. The big TV is one element from the
 * touch on the list to the end, so it grows once, from the place of the TV that was touched (`from`).
 */
@Component({
  selector: 'app-tv-add-scene',
  imports: [TvAddDevice, TvIcon],
  templateUrl: './tv-add-scene.html',
  styleUrls: ['../../../shared/ui/tv-drawing.css', './tv-add-scene.css'],
  host: { 'aria-hidden': 'true', '[attr.data-scene]': 'scene()' },
})
export class TvAddScene {
  readonly scene = input.required<AddScene>();
  /** This phone searches, not a PC. */
  readonly byPhone = input(false);
  /** How much of the time to accept on the TV is left, from 1 to 0. */
  readonly left = input(1);
  /** The TV that was touched, by its name. */
  readonly name = input('');
  /** The place and the size the big TV grows from. */
  readonly from = input<string | null>(null);

  protected readonly source = computed(() => ['search', 'found', 'quiet'].includes(this.scene()));
  protected readonly bits = BITS;
}
