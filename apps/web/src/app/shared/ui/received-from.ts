import { Component, computed, inject, input } from '@angular/core';
import { ClockService } from '../../core/time/clock.service';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WEEKDAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' });

/** "Até domingo, 23h59", or that it is over. */
export function untilText(until: string, now: Date): string {
  const end = new Date(until);
  if (end <= now) return $localize`:@@family.over:O acesso acabou`;
  // The end is the first instant without the access: midnight is the last minute of the day before.
  const midnight = end.getHours() === 0 && end.getMinutes() === 0;
  const last = midnight ? new Date(end.getTime() - MINUTE) : end;
  const minutes = last.getMinutes();
  const hour = `${last.getHours()}h${minutes ? String(minutes).padStart(2, '0') : ''}`;
  const startOf = (date: Date) => new Date(date).setHours(0, 0, 0, 0);
  const days = Math.round((startOf(last) - startOf(now)) / DAY);
  const date = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    // A day of the other year is only in doubt when it is almost a year away.
    ...(days < 330 ? {} : { year: 'numeric' }),
  }).format(last);
  const day =
    days === 0
      ? $localize`:@@family.today:hoje`
      : days === 1
        ? $localize`:@@family.tomorrow:amanhã`
        : days > 1 && days < 7
          ? WEEKDAY.format(last).replace('-feira', '')
          : date;
  return $localize`:@@family.until:Até ${day}:day:, ${hour}:hour:`;
}

/**
 * The line under the name of a thing received from another person: whose it is and until when. Without an end it says only
 * whose it is; without an owner, nothing. It asks nothing from the API: whoever shows the thing knows both.
 */
@Component({
  selector: 'app-received-from',
  template: `
    @if (owner(); as owner) {
      <span class="ui-row-sub">
        <span i18n="@@received.from">De {{ owner }}</span>
        @if (end(); as end) {
          &ngsp;<span>{{ end }}</span>
        }
      </span>
    }
  `,
  styles: `
    .ui-row-sub {
      display: flex;
      flex-wrap: wrap;
      column-gap: var(--space-2);
      overflow-wrap: anywhere;
    }
  `,
})
export class ReceivedFrom {
  private readonly now = inject(ClockService).now;

  readonly owner = input.required<string | null | undefined>();
  /** The first instant without the access; `null`: it has no end. */
  readonly until = input<string | null | undefined>(null);

  protected readonly end = computed(() => {
    const until = this.until();
    return until ? untilText(until, this.now()) : null;
  });
}
