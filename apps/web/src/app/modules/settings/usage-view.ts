import { Component, computed, input, signal } from '@angular/core';
import type { ModuleUsage, PersonTime } from './people-api';
import { durationText } from './usage-limits';

const PERIODS = ['today', 'week', 'month'] as const;
type Period = (typeof PERIODS)[number];

export function timedModuleName(module: string): string {
  return module === 'module:tv'
    ? $localize`:@@settings.time.module.tv:TV`
    : $localize`:@@settings.time.module.pc:PC`;
}

function minutesOf(usage: ModuleUsage, period: Period): number {
  if (period === 'today') return Number(usage.minutesUsedToday);
  return Number(period === 'week' ? usage.minutesLast7Days : usage.minutesLast30Days);
}

/** O que enche a barra: hoje, tudo o que a pessoa pode usar (se há limite); nos outros períodos, só o próprio uso. */
function scaleOf(usage: ModuleUsage, period: Period): number {
  const minutes = minutesOf(usage, period);
  return period === 'today' ? minutes + Number(usage.minutesLeftToday ?? 0) : minutes;
}

/** Um dia da API ("2026-12-07") sem o fuso do aparelho o empurrar para o vizinho. */
const dateOf = (day: string) => new Date(`${day}T12:00:00`);

/** Quando algo aconteceu, curto, no fuso do aparelho. */
export function momentText(value: string): string {
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(
    new Date(value),
  );
}

/**
 * O uso de uma pessoa por módulo: hoje, 7 e 30 dias. Cada barra traz o nome e o tempo escritos, então se lê sem a cor e sem a
 * barra. O mesmo desenho serve a quem administra e à própria pessoa: os dois veem os mesmos números.
 */
@Component({
  selector: 'app-usage-view',
  template: `
    <div
      class="periods"
      role="group"
      aria-label="Período"
      i18n-aria-label="@@settings.usage-view.period"
    >
      @for (option of periods; track option) {
        <button
          type="button"
          class="secondary ui-btn"
          [class.on]="period() === option"
          [attr.aria-pressed]="period() === option"
          (click)="period.set(option)"
        >
          {{ periodText(option) }}
        </button>
      }
    </div>

    <ul class="bars ui-plain">
      @for (bar of bars(); track bar.module) {
        <li>
          <p class="line">
            <span>{{ bar.name }}</span>
            <strong>{{ bar.text }}</strong>
          </p>
          @if (bar.measured) {
            <span class="track" aria-hidden="true"
              ><span class="fill" [style.width.%]="bar.percent"></span
            ></span>
          }
        </li>
      }
    </ul>

    @if (days().length > 0) {
      <details [open]="period() === 'week'">
        <summary i18n="@@settings.usage-view.by-day">Dia a Dia</summary>
        <ul class="bars ui-plain">
          @for (day of days(); track day.day) {
            <li>
              <p class="line">
                <span>{{ day.name }}</span>
                <strong>{{ day.text }}</strong>
              </p>
              <span class="track" aria-hidden="true"
                ><span class="fill" [style.width.%]="day.percent"></span
              ></span>
            </li>
          }
        </ul>
      </details>
    }

    <p class="line">
      <span i18n="@@settings.usage-view.last">Última atividade</span>
      <strong>{{ last() }}</strong>
    </p>
    @if (devices().length > 0) {
      <h3 i18n="@@settings.usage-view.devices">Aparelhos Usados</h3>
      <ul class="devices ui-plain">
        @for (device of devices(); track device.key) {
          <li class="line">
            <span>{{ device.name }}</span>
            <span class="when">{{ device.when }}</span>
          </li>
        }
      </ul>
    }
  `,
  styleUrls: ['./fold.css', './usage-view.css'],
})
export class UsageView {
  readonly time = input.required<Pick<PersonTime, 'modules' | 'devices' | 'lastActivityAt'>>();

  protected readonly periods = PERIODS;
  protected readonly period = signal<Period>('today');

  protected readonly bars = computed(() => {
    const period = this.period();
    const modules = this.time().modules;
    const most = Math.max(1, ...modules.map((usage) => scaleOf(usage, period)));
    return modules.map((usage) => {
      const minutes = minutesOf(usage, period);
      return {
        module: usage.module,
        name: timedModuleName(usage.module),
        measured: usage.measured,
        text: usage.measured
          ? durationText(minutes)
          : $localize`:@@settings.usage-view.unmeasured:ainda não contado`,
        percent: (minutes / most) * 100,
      };
    });
  });

  /** Os dias com uso no período, do mais novo ao mais velho; hoje já é a barra de cima. */
  protected readonly days = computed(() => {
    if (this.period() === 'today') return [];
    const byDay = new Map<string, { total: number; parts: string[] }>();
    for (const usage of this.time().modules) {
      for (const { day, minutes } of usage.days) {
        const entry = byDay.get(day) ?? { total: 0, parts: [] };
        const count = Number(minutes);
        entry.total += count;
        entry.parts.push(`${timedModuleName(usage.module)} ${durationText(count)}`);
        byDay.set(day, entry);
      }
    }
    const oldest = new Date();
    oldest.setHours(0, 0, 0, 0);
    oldest.setDate(oldest.getDate() - (this.period() === 'week' ? 6 : 29));
    const shown = [...byDay]
      .filter(([day]) => dateOf(day) >= oldest)
      .sort(([a], [b]) => b.localeCompare(a));
    const most = Math.max(1, ...shown.map(([, { total }]) => total));
    const format = new Intl.DateTimeFormat('pt-BR', {
      weekday: 'short',
      day: '2-digit',
      month: '2-digit',
    });
    return shown.map(([day, { total, parts }]) => ({
      day,
      name: format.format(dateOf(day)),
      text: parts.join(' · '),
      percent: (total / most) * 100,
    }));
  });

  protected readonly last = computed(() => {
    const at = this.time().lastActivityAt;
    return at ? momentText(at) : $localize`:@@settings.usage-view.none:Nenhuma ainda`;
  });

  protected readonly devices = computed(() =>
    this.time().devices.map(({ module, name, lastUsedAt }) => ({
      key: `${module}/${name}`,
      name: `${name} (${timedModuleName(module)})`,
      when: momentText(lastUsedAt),
    })),
  );

  protected periodText(period: Period): string {
    switch (period) {
      case 'today':
        return $localize`:@@settings.usage-view.today:Hoje`;
      case 'week':
        return $localize`:@@settings.usage-view.week:7 Dias`;
      case 'month':
        return $localize`:@@settings.usage-view.month:30 Dias`;
    }
  }
}
