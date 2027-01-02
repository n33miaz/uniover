import { Component, computed, input, linkedSignal } from '@angular/core';
import { ModuleIcon } from './module-icon';
import { type FamilyTime, weekOf } from './usage-days';
import { durationText, timedModuleName } from './usage-text';

/**
 * The time of use of a person in a family: a day in large numbers, the last seven days as bars and one row for each module that
 * is measured. It starts on today, and a day that is touched takes the place of it. Who sees the person and the person see this
 * same drawing, with the same numbers.
 */
@Component({
  selector: 'app-usage-week',
  imports: [ModuleIcon],
  template: `
    @if (shown(); as shown) {
      <p class="shown">
        <span class="when">{{ shown.name }}</span>&ngsp;
        @for (day of [shown]; track day.day) {
          <strong class="total">{{ duration(day.minutes) }}</strong>
        }
      </p>
      <div class="days" role="radiogroup" aria-label="Dia" i18n-aria-label="@@usage.week.days">
        @for (day of week(); track day.day) {
          <label class="day">
            <input
              type="radio"
              [name]="'usage-week-' + key()"
              [value]="day.day"
              [checked]="day.day === shown.day"
              [attr.aria-label]="day.name + ': ' + duration(day.minutes)"
              (change)="picked.set(day.day)"
            />
            <span class="bar" aria-hidden="true">
              @if (day.minutes > 0) {
                <span class="fill" [style.--level]="day.level"></span>
              }
            </span>
            <span class="short" aria-hidden="true">{{ day.short }}</span>
          </label>
        }
      </div>
      <ul class="modules ui-plain">
        @for (use of shown.modules; track use.module) {
          <li class="module">
            <span class="ui-tile"><app-module-icon [module]="use.module" /></span>
            <span class="name">{{ name(use.module) }}</span>&ngsp;
            <strong>{{ duration(use.minutes) }}</strong>
          </li>
        }
      </ul>
    }
  `,
  styleUrl: './usage-week.css',
})
export class UsageWeek {
  readonly usage = input.required<FamilyTime>();
  /** What tells this week from the others of the same page. */
  readonly key = input.required<string>();

  protected readonly duration = durationText;
  protected readonly name = timedModuleName;

  protected readonly week = computed(() => weekOf(this.usage(), new Date()));
  protected readonly picked = linkedSignal(() => this.week().at(-1)?.day);
  protected readonly shown = computed(() => {
    const day = this.week().find(({ day }) => day === this.picked());
    return day?.modules.length ? day : null;
  });
}
