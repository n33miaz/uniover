import { Component, computed, inject, model } from '@angular/core';
import { ClockService } from '../../core/time/clock.service';

const CHOICES: readonly (readonly [id: string, name: string])[] = [
  ['hours', $localize`:@@family.length.hours:Horas`],
  ['day', $localize`:@@family.length.day:1 dia`],
  ['weekend', $localize`:@@family.length.weekend:Fim de semana`],
  ['week', $localize`:@@family.length.week:1 semana`],
  ['month', $localize`:@@family.length.month:1 mês`],
  ['date', $localize`:@@family.length.date:Escolher o dia`],
  ['forever', $localize`:@@family.length.forever:Para sempre`],
];

/** The day of a date in this device, as the API writes it. */
function dayOf(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** The button that repeats the choice of a person. A chosen day goes on one day. */
export function extendLabel(length: string): string {
  const [choice, hours] = length.split(':');
  switch (choice) {
    case 'hours':
      return $localize`:@@family.extend.hours:+ ${hours}:hours: h`;
    case 'weekend':
      return $localize`:@@family.extend.weekend:+ Fim de semana`;
    case 'week':
      return $localize`:@@family.extend.week:+ 1 semana`;
    case 'month':
      return $localize`:@@family.extend.month:+ 1 mês`;
    default:
      return $localize`:@@family.extend.day:+ 1 dia`;
  }
}

/** For how long: a choice that the server turns into an end (`hours:3`, `day`, `date:2027-01-31`), never an instant. */
@Component({
  selector: 'app-family-length',
  template: `
    <select
      id="family-length"
      class="ui-input"
      aria-labelledby="family-until"
      [value]="choice()"
      (change)="pick($any($event.target).value)"
    >
      @for (option of choices; track option[0]) {
        <option [value]="option[0]" [selected]="option[0] === choice()">{{ option[1] }}</option>
      }
    </select>
    @if (choice() === 'hours') {
      <select
        id="family-hours"
        class="ui-input ui-rise"
        aria-label="Quantas horas"
        i18n-aria-label="@@family.length.how-many"
        (change)="length.set('hours:' + $any($event.target).value)"
      >
        @for (hours of hourly; track hours) {
          <option
            [value]="hours"
            [selected]="'hours:' + hours === length()"
            i18n="@@family.length.count"
          >
            {{ hours }} h
          </option>
        }
      </select>
    }
    @if (choice() === 'date') {
      <input
        #day
        id="family-date"
        class="ui-input ui-rise"
        type="date"
        aria-label="Até que dia"
        i18n-aria-label="@@family.length.which-day"
        [min]="today()"
        [max]="lastDay()"
        [value]="length().slice(5)"
        (change)="day.value && length.set('date:' + day.value)"
      />
    }
  `,
  styles: `
    :host {
      display: flex;
      gap: var(--space-2);
    }
    .ui-input {
      flex: 1 1 0;
      min-width: 0;
      scroll-margin-bottom: var(--family-save-room, 0px);
    }
  `,
})
export class FamilyLength {
  private readonly now = inject(ClockService).now;
  readonly length = model.required<string>();

  protected readonly choices = CHOICES;
  protected readonly hourly = Array.from({ length: 12 }, (_, index) => index + 1);
  protected readonly choice = computed(() => this.length().split(':')[0]);
  protected readonly today = computed(() => dayOf(this.now()));
  protected readonly lastDay = computed(() => {
    const now = this.now();
    return dayOf(new Date(now.getFullYear() + 1, now.getMonth(), now.getDate()));
  });

  protected pick(choice: string): void {
    this.length.set(
      choice === 'hours' ? 'hours:3' : choice === 'date' ? `date:${this.today()}` : choice,
    );
  }
}
