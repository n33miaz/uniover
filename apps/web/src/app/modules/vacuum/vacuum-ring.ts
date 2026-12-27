import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { batteryOf, stateText, type VacuumUnit } from './vacuum-types';

/** The ring of a robot, the twin of the ones of the TV and of "Ar": the state in words, and the battery in the arc. */
@Component({
  selector: 'app-vacuum-ring',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ring">
      <!-- Another robot is another light: it goes round once. -->
      @for (id of [unit().id]; track id) {
        <span class="rim ui-sweep sweep" aria-hidden="true"></span>
      }
      <span class="plate"></span>
      @if (battery() !== null) {
        <svg viewBox="0 0 200 200" aria-hidden="true">
          <circle class="track" cx="100" cy="100" r="84" pathLength="360" />
          <circle
            class="arc"
            cx="100"
            cy="100"
            r="84"
            pathLength="360"
            [attr.stroke-dasharray]="arc()"
          />
        </svg>
      }
      <div class="inside">
        <p class="state">{{ state() }}</p>
        @if (battery() !== null) {
          <p class="battery" i18n="@@vacuum.battery">{{ battery() }}% de bateria</p>
        }
      </div>
    </div>
  `,
  styleUrl: './vacuum-ring.css',
})
export class VacuumRing {
  readonly unit = input.required<VacuumUnit>();
  protected readonly state = computed(() => stateText(this.unit()));
  protected readonly battery = computed(() => batteryOf(this.unit()));
  /** The arc leaves a quarter open below, as in "Ar". */
  protected readonly arc = computed(() => `${(270 * (this.battery() ?? 0)) / 100} 360`);
}
