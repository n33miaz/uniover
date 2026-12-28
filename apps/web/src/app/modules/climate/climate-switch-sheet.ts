import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import { clockTime } from '../../shared/ui/power-schedule';
import { ReceivedFrom } from '../../shared/ui/received-from';
import { StatusDot } from '../../shared/ui/status-dot';
import { TvIcon } from '../../shared/ui/tv-icon';
import { ClimateIcon } from './climate-icon';
import { degrees, phaseOf, stateLabel } from './climate-labels';
import { ClimateSheet } from './climate-sheet';
import { offAt, type ClimateUnit } from './climate-types';

/** The sheet with the units, opened by the name in the header: a touch on a row takes that unit to the page. */
@Component({
  selector: 'app-climate-switch-sheet',
  imports: [ClimateIcon, ClimateSheet, ReceivedFrom, StatusDot, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-climate-sheet [heading]="heading" (closed)="closed.emit()">
      <ul class="ui-group ui-stagger">
        @for (row of rows(); track row.unit.id) {
          <li class="ui-rise">
            <button
              type="button"
              class="ui-row"
              [attr.aria-current]="row.unit.id === current() ? 'true' : null"
              (click)="pick(row.unit.id)"
            >
              <span class="ui-tile"><app-climate-icon [mode]="row.mode" /></span>
              <span class="ui-row-text">
                <strong class="ui-row-title">{{ row.unit.name }} </strong>
                <span class="ui-row-sub">{{ row.state }} </span>
              </span>
              @if (row.degrees; as degrees) {
                <span class="degrees">{{ degrees }}°</span>
              }
              <app-status-dot class="dot" [phase]="row.phase" />
              <app-tv-icon class="check" [class.on]="row.unit.id === current()" name="check" />
              @if (row.owner) {
                <app-received-from [owner]="row.owner" [until]="row.unit.until" />
              }
            </button>
          </li>
        }
      </ul>
    </app-climate-sheet>
  `,
  styleUrl: './climate-sheet-rows.css',
  // Whose the unit is takes the width of the row, under its texts: beside the degrees it would break in two lines.
  styles: `
    .ui-row {
      flex-wrap: wrap;
      row-gap: 2px;
    }
    .ui-row-text {
      flex-basis: 0;
    }
    app-received-from {
      flex-basis: 100%;
      padding-left: calc(40px + var(--space-3));
    }
  `,
})
export class ClimateSwitchSheet {
  readonly units = input.required<readonly ClimateUnit[]>();
  /** The id of the unit on the page. */
  readonly current = input.required<string>();
  /** Who shares the received units, by the account. */
  readonly holders = input.required<Readonly<Record<string, string>>>();
  /** The time now, for the timers. */
  readonly now = input.required<number>();
  readonly picked = output<string>();
  readonly closed = output<void>();

  private readonly sheet = viewChild.required(ClimateSheet);
  protected readonly heading = $localize`:@@climate.switch.title:Escolher o ar`;
  protected readonly rows = computed(() =>
    this.units().map((unit) => {
      const { online, state } = unit;
      const off = online ? offAt(unit, this.now()) : null;
      const time = off && clockTime(off);
      return {
        unit,
        owner: this.holders()[unit.sharedBy ?? ''],
        mode: online && state.power ? state.mode : null,
        state: [stateLabel(unit), time && $localize`:@@climate.card.off-at:desliga às ${time}:off:`]
          .filter(Boolean)
          .join(' · '),
        degrees: online && state.target !== null ? degrees(state.target) : null,
        phase: phaseOf(unit),
      };
    }),
  );

  protected pick(id: string): void {
    this.picked.emit(id);
    this.sheet().close();
  }
}
