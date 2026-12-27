import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  viewChild,
} from '@angular/core';
import { CardSheet } from '../../shared/ui/card-sheet';
import { StatusDot } from '../../shared/ui/status-dot';
import { TvIcon } from '../../shared/ui/tv-icon';
import { VacuumIcon } from './vacuum-icon';
import { batteryOf, phaseOf, stateText, type VacuumUnit } from './vacuum-types';

/** The sheet with the robots, opened by the name in the header: a touch on a row takes that robot to the page. */
@Component({
  selector: 'app-vacuum-switch-sheet',
  imports: [CardSheet, StatusDot, TvIcon, VacuumIcon],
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
            </button>
          </li>
        }
      </ul>
    </app-card-sheet>
  `,
  styleUrl: '../../shared/ui/sheet-rows.css',
})
export class VacuumSwitchSheet {
  readonly units = input.required<readonly VacuumUnit[]>();
  /** The id of the robot on the page. */
  readonly current = input.required<string>();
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
    })),
  );

  protected pick(id: string): void {
    this.picked.emit(id);
    this.sheet().close();
  }
}
