import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  linkedSignal,
  output,
} from '@angular/core';
import { TvIcon } from '../../shared/ui/tv-icon';
import { ClimateIcon } from './climate-icon';
import { degrees, unitLabel } from './climate-labels';
import { limitsOf, type ClimateUnit } from './climate-types';

/** Up to how many units fit side by side in the narrowest phone; with more, the row goes sideways and shows that it does. */
const SIDE_BY_SIDE = 6;

/** Every unit of the home under the header, with what each one does now: a touch takes it to the page. */
@Component({
  selector: 'app-climate-units-row',
  imports: [ClimateIcon, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'group',
    'aria-label': $localize`:@@climate.units:Ares da casa`,
    '[class.many]': 'units().length > sideBySide',
  },
  template: `
    @for (one of row(); track one.id) {
      <button
        type="button"
        class="unit"
        [class.lost]="!one.online"
        [attr.data-mood]="one.mood"
        [attr.aria-pressed]="one.id === current()"
        [attr.aria-label]="one.label"
        (click)="picked.emit(one.id)"
      >
        <!-- The name of the button says it in words. -->
        <span class="face" aria-hidden="true">
          @if (one.degrees) {
            {{ one.degrees }}
          } @else if (one.mood || !one.online) {
            <app-climate-icon [mode]="one.mood ?? 'offline'" />
          } @else {
            <app-tv-icon name="power" />
          }
        </span>
        <span class="unit-name">{{ one.name }}</span>
      </button>
    }
  `,
  styleUrls: ['./climate-mood.css', './climate-units-row.css'],
})
export class ClimateUnitsRow {
  readonly units = input.required<readonly ClimateUnit[]>();
  /** The id of the unit on the page. */
  readonly current = input.required<string>();
  /** The degrees are still changing: the row waits for the last one, so the ring is all that moves. */
  readonly changing = input(false);
  readonly picked = output<string>();

  protected readonly sideBySide = SIDE_BY_SIDE;
  private readonly settled = linkedSignal<
    { units: readonly ClimateUnit[]; changing: boolean },
    readonly ClimateUnit[]
  >({
    source: () => ({ units: this.units(), changing: this.changing() }),
    computation: ({ units, changing }, last) => (changing && last ? last.value : units),
  });
  protected readonly row = computed(() =>
    this.settled().map((unit) => {
      const { id, name, online, state } = unit;
      const on = online && state.power;
      const told = on && state.mode !== 'fan' && limitsOf(unit) ? state.target : null;
      return {
        id,
        name,
        online,
        mood: on ? (state.mode ?? 'auto') : null,
        degrees: told === null ? null : `${degrees(told)}°`,
        label: unitLabel(unit, told),
      };
    }),
  );

  constructor() {
    const row = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // The chosen unit is in sight when the row opens, and when the sheet of the units chooses one.
    afterRenderEffect(() => {
      this.current();
      const chosen = row.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (!chosen) return;
      const [start, end] = [chosen.offsetLeft, chosen.offsetLeft + chosen.offsetWidth];
      if (start < row.scrollLeft) row.scrollLeft = start;
      else if (end > row.scrollLeft + row.clientWidth) row.scrollLeft = end - row.clientWidth;
    });
  }
}
