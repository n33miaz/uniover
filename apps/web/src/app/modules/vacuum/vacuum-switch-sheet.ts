import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import { CardSheet } from '../../shared/ui/card-sheet';
import { ReceivedFrom } from '../../shared/ui/received-from';
import { StatusDot } from '../../shared/ui/status-dot';
import { TvIcon } from '../../shared/ui/tv-icon';
import { VacuumIcon } from './vacuum-icon';
import { batteryOf, phaseOf, stateText, type VacuumUnit } from './vacuum-types';

/** The sheet with the robots, opened by the name in the header: a touch on a row takes that robot to the page. */
@Component({
  selector: 'app-vacuum-switch-sheet',
  imports: [CardSheet, ReceivedFrom, StatusDot, TvIcon, VacuumIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-card-sheet [heading]="heading" (closed)="closed.emit()">
      <ul class="ui-group ui-stagger">
        @for (row of rows(); track row.id) {
          <li class="ui-rise">
            <button
              type="button"
              class="ui-row"
              [attr.aria-current]="row.id === current() ? 'true' : null"
              (click)="pick(row.id)"
            >
              <span class="ui-tile"><app-vacuum-icon /></span>
              <span class="ui-row-text">
                <strong class="ui-row-title">{{ row.name }} </strong>
                <span class="ui-row-sub">{{ row.state }} </span>
              </span>
              @if (row.battery !== null) {
                <span class="degrees">{{ row.battery }}%</span>
              }
              <app-status-dot class="dot" [phase]="row.phase" />
              <app-tv-icon class="check" [class.on]="row.id === current()" name="check" />
              @if (row.owner) {
                <app-received-from [owner]="row.owner" [until]="row.until" />
              }
            </button>
          </li>
        }
      </ul>
    </app-card-sheet>
  `,
  styleUrl: '../../shared/ui/sheet-rows.css',
  // Whose the robot is takes the width of the row, under its texts, as in "Ar".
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
export class VacuumSwitchSheet {
  readonly units = input.required<readonly VacuumUnit[]>();
  /** The id of the robot on the page. */
  readonly current = input.required<string>();
  /** Who shares the received robots, by the account. */
  readonly holders = input<Readonly<Record<string, string>>>({});
  readonly picked = output<string>();
  readonly closed = output<void>();

  private readonly sheet = viewChild.required(CardSheet);
  protected readonly heading = $localize`:@@vacuum.switch.title:Escolher o robô`;
  protected readonly rows = computed(() =>
    this.units().map((unit) => ({
      id: unit.id,
      name: unit.name,
      state: unit.controls || unit.failure ? stateText(unit) : $localize`:@@vacuum.reading:Lendo…`,
      battery: batteryOf(unit),
      phase: phaseOf(unit),
      owner: this.holders()[unit.sharedBy ?? ''],
      until: unit.until,
    })),
  );

  protected pick(id: string): void {
    this.picked.emit(id);
    this.sheet().close();
  }
}
