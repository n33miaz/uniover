import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
} from '@angular/core';
import { TvIcon } from '../../shared/ui/tv-icon';
import { ClimateHoldKey } from './climate-hold-key';
import { NO_TIME, controlLabel, duration, optionsOf, valueText } from './climate-labels';
import { ClimateOffSheet } from './climate-off-sheet';
import { ClimateOptionsSheet } from './climate-options-sheet';
import { ClimateSlide } from './climate-slide';
import { ClimateStore } from './climate-store';
import {
  controlOf,
  fitTarget,
  fitsOneLine,
  type ClimateControl,
  type ClimateOption,
  type ClimateUnit,
  type ClimateValue,
} from './climate-types';

/** The hours a timer offers: whole ones, which every unit takes. */
const HOURS = [1, 2, 4, 6, 8, 12, 24];
/** The option that clears a timer. */
const CLEAR = '';

/** How a row is drawn: `slide` and `open` are the two shapes of a choice, and a timer opens too. */
type Shape = 'switch' | 'slide' | 'open' | 'range' | 'info';

interface Row {
  readonly id: string;
  readonly shape: Shape;
  readonly label: string;
  readonly value: string;
  readonly control: ClimateControl;
  readonly options: readonly ClimateOption[];
  /** The last change of this control was refused: why. */
  readonly failure: string | null;
}

function shapeOf(control: ClimateControl, options: readonly ClimateOption[]): Shape {
  if (control.kind === 'choice') return fitsOneLine(options) ? 'slide' : 'open';
  return control.kind === 'timer' ? 'open' : (control.kind as Shape);
}

/** The minutes of a timer as options, after the one that clears it. */
function hoursOf({ max = 1440 }: ClimateControl): readonly ClimateOption[] {
  return [
    { id: CLEAR, label: NO_TIME },
    ...HOURS.map((hours) => hours * 60)
      .filter((minutes) => minutes <= max)
      .map((minutes) => ({ id: String(minutes), label: duration(minutes) })),
  ];
}

/**
 * A group of controls, one row for each, drawn only by what the API says of them. A blocked one is off and says why; a
 * refused change goes back, with the reason in its own row, which may be far from the notice of the page or in a sheet over it.
 */
@Component({
  selector: 'app-climate-controls',
  imports: [
    ClimateHoldKey,
    ClimateOffSheet,
    ClimateOptionsSheet,
    ClimateSlide,
    NgTemplateOutlet,
    TvIcon,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #text let-row>
      <span class="ui-row-text">
        <span class="ui-row-title">{{ row.label }} </span>
        @if (row.failure) {
          <span class="ui-row-sub failure" [attr.role]="inSheet() ? 'alert' : null">{{
            row.failure
          }}</span>
        } @else if (row.control.blocked) {
          <span class="ui-row-sub">{{ row.control.blocked }} </span>
        }
      </span>
    </ng-template>
    <ul class="ui-group">
      @for (row of rows(); track row.id) {
        <li>
          @switch (row.shape) {
            @case ('switch') {
              <label class="ui-row" [attr.aria-disabled]="row.control.blocked ? 'true' : null">
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
                <input
                  type="checkbox"
                  role="switch"
                  class="ui-switch"
                  [checked]="row.control.value === true"
                  [disabled]="!!row.control.blocked"
                  (change)="set(row, $any($event.target).checked)"
                />
              </label>
            }
            @case ('slide') {
              <div class="ui-row slide">
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
                <app-climate-slide
                  [label]="row.label"
                  [options]="row.options"
                  [value]="row.control.value"
                  [disabled]="!!row.control.blocked"
                  (picked)="set(row, $event)"
                />
              </div>
            }
            @case ('open') {
              <button
                type="button"
                class="ui-row"
                [attr.aria-haspopup]="'dialog'"
                [disabled]="!!row.control.blocked"
                (click)="opened.set(row.id)"
              >
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
                <span class="value">{{ row.value }}</span>
                <app-tv-icon class="go" name="right" />
              </button>
            }
            @case ('range') {
              <div class="ui-row" role="group" [attr.aria-label]="row.label">
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
                <button
                  type="button"
                  class="step"
                  [attr.aria-label]="less(row.label)"
                  [disabled]="!!row.control.blocked || row.control.value === row.control.min"
                  (appHoldKey)="step(row.id, -1)"
                >
                  <app-tv-icon name="minus" />
                </button>
                <output class="value">{{ row.value }}</output>
                <button
                  type="button"
                  class="step"
                  [attr.aria-label]="more(row.label)"
                  [disabled]="!!row.control.blocked || row.control.value === row.control.max"
                  (appHoldKey)="step(row.id, 1)"
                >
                  <app-tv-icon name="plus" />
                </button>
              </div>
            }
            @case ('info') {
              <div class="ui-row">
                <ng-container
                  [ngTemplateOutlet]="text"
                  [ngTemplateOutletContext]="{ $implicit: row }"
                />
                <span class="value">{{ row.value }}</span>
              </div>
            }
          }
        </li>
      }
    </ul>
    @if (open(); as row) {
      @if (row.id === 'offTimer') {
        <app-climate-off-sheet [unit]="unit()" [now]="now()" (closed)="opened.set(null)" />
      } @else {
        <app-climate-options-sheet
          [heading]="row.label"
          [options]="row.options"
          [current]="row.control.value ?? clear"
          (picked)="pick(row, $event)"
          (closed)="opened.set(null)"
        />
      }
    }
  `,
  styleUrl: '../../shared/ui/control-rows.css',
})
export class ClimateControls {
  readonly unit = input.required<ClimateUnit>();
  readonly controls = input.required<readonly ClimateControl[]>();
  /** The time now, for the timers. */
  readonly now = input.required<number>();
  /** Over the page: its notice is out of reach, so the row is the one that speaks. */
  readonly inSheet = input(false);

  private readonly store = inject(ClimateStore);
  protected readonly clear = CLEAR;
  /** The id of the control whose sheet is open; another unit closes it. */
  protected readonly opened = linkedSignal<string, string | null>({
    source: () => this.unit().id,
    computation: () => null,
  });
  protected readonly rows = computed<readonly Row[]>(() => {
    const note = this.store.note();
    const refused = note?.kind === 'failed' && note.unit === this.unit().id ? note : null;
    return this.controls().map((control) => {
      const options = control.kind === 'timer' ? hoursOf(control) : optionsOf(control);
      return {
        id: control.id,
        shape: shapeOf(control, options),
        label: controlLabel(control),
        value: valueText(control, this.unit(), this.now()),
        control,
        options,
        failure: refused?.change && control.id in refused.change ? refused.text : null,
      };
    });
  });
  protected readonly open = computed(() => this.rows().find(({ id }) => id === this.opened()));

  protected more(label: string): string {
    return $localize`:@@climate.control.more:Mais ${label}:label:`;
  }

  protected less(label: string): string {
    return $localize`:@@climate.control.less:Menos ${label}:label:`;
  }

  protected set({ id }: Row, value: ClimateValue): void {
    void this.store.change(this.unit().id, { [id]: value });
  }

  protected pick(row: Row, option: string): void {
    if (row.control.kind !== 'timer') this.set(row, option);
    else this.set(row, option === CLEAR ? null : Number(option));
  }

  /** Reads the store: a second quick touch may come before the screen is drawn. */
  protected step(id: string, direction: 1 | -1): void {
    const unit = this.store.units().find((one) => one.id === this.unit().id);
    const control = controlOf(unit, id);
    if (!control) return;
    const { value, min = 0, max = 100, step = 1 } = control;
    const from = typeof value === 'number' ? value + direction * step : min;
    const next = fitTarget(from, { min, max, step });
    if (next !== value) this.store.changeAfterRest(this.unit().id, { [id]: next });
  }
}
