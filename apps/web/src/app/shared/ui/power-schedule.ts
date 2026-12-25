import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  model,
  output,
  signal,
} from '@angular/core';
import { PressFx } from './press-fx';
import { TvIcon } from './tv-icon';

/** O desligamento que espera a hora dele. */
export interface PendingPowerOff {
  /** A hora marcada (ISO 8601, UTC). */
  readonly at: string;
  /** Ainda dá para cancelar (o pedido não está sendo entregue agora). */
  readonly cancellable: boolean;
  /** O fuso em que a hora é mostrada; sem ele, o do aparelho. */
  readonly timeZone?: string;
}

/**
 * "Agendar desligamento", a mesma linha na folha de energia da TV e na do PC: abre os tempos prontos (15 min, 30 min, 1 h, 2 h) e
 * "Escolher horário"; com um agendamento valendo mostra "Desliga às HH:MM", o tempo que falta, e permite cancelá-lo. Ela só
 * escolhe a hora: quem a usa agenda, cancela e diz o que deu errado. O que for posto dentro dela aparece no fim do corpo.
 */
@Component({
  selector: 'app-power-schedule',
  imports: [PressFx, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'opt schedule', '[class.expanded]': 'open()' },
  template: `
    <button
      type="button"
      class="opt-head schedule-toggle"
      appPressFx="clock"
      aria-controls="power-schedule-body"
      [attr.aria-expanded]="open()"
      (click)="toggle()"
    >
      <span class="opt-icon" aria-hidden="true"><app-tv-icon name="clock-animated" /></span>
      <span id="power-schedule-title" class="opt-title" i18n="@@tv.power.schedule"
        >Agendar desligamento</span
      >
      <app-tv-icon class="chevron" name="down" />
    </button>
    <div id="power-schedule-body" class="opt-body" [attr.inert]="open() ? null : ''">
      <div>
        <div class="opt-inner">
          @if (active(); as active) {
            <p class="schedule-active">
              <span i18n="@@tv.power.schedule.active">Desliga às {{ activeTime(active) }}</span>
              @if (remaining(); as left) {
                <span class="left">{{ left }}</span>
              }
            </p>
            <button
              type="button"
              class="ui-btn schedule-cancel"
              [disabled]="busy() || !active.cancellable"
              (click)="cancelled.emit()"
              i18n="@@tv.power.schedule.cancel"
            >
              Cancelar agendamento
            </button>
          }
          @if (canChoose()) {
            <div class="chips" role="group" aria-labelledby="power-schedule-title">
              @for (chip of chips; track chip.minutes) {
                <button
                  type="button"
                  class="chip"
                  [attr.aria-pressed]="selected() === chip.minutes"
                  [disabled]="busy()"
                  (click)="chooseMinutes(chip.minutes)"
                >
                  {{ chip.label }}
                </button>
              }
              <button
                type="button"
                class="chip custom"
                [attr.aria-pressed]="selected() === 'custom'"
                [disabled]="busy()"
                (click)="chooseCustom()"
                i18n="@@tv.power.schedule.custom"
              >
                Escolher horário
              </button>
            </div>
            @if (selected() === 'custom') {
              <form class="day-form" (submit)="$event.preventDefault()">
                <label class="day-time" for="power-day-time" i18n="@@tv.power.schedule.day-time"
                  >Horário do dia</label
                >
                <input
                  id="power-day-time"
                  class="ui-input"
                  type="time"
                  [value]="dayTime()"
                  [disabled]="busy()"
                  (change)="updateDayTime($event)"
                />
              </form>
            }
            @if (chosen(); as date) {
              <button
                type="button"
                class="ui-btn primary schedule-confirm"
                [disabled]="busy()"
                (click)="requested.emit(date)"
                i18n="@@tv.power.schedule.confirm"
              >
                Agendar para {{ clock(date) }}
              </button>
            }
          }
          <ng-content />
        </div>
      </div>
    </div>
  `,
  styleUrl: './power-schedule.css',
})
export class PowerSchedule {
  /** O agendamento que vale agora, ou `null`. */
  readonly active = input.required<PendingPowerOff | null>();
  /** Há quem desligue na hora: os tempos aparecem. */
  readonly canChoose = input(true);
  /** Um pedido está a caminho: nada pode ser tocado. */
  readonly busy = input(false);
  /** O relógio da folha, que quem a usa renova junto com a leitura do agendamento. */
  readonly now = input.required<number>();
  /** A hora escolhida e ainda não agendada. Quem agenda a limpa quando dá certo. */
  readonly chosen = model<Date | null>(null);
  readonly requested = output<Date>();
  readonly cancelled = output<void>();

  /** O corpo aberto (os tempos, o horário e o agendamento que vale). Começa fechado. */
  protected readonly open = signal(false);
  private readonly picked = signal<number | 'custom' | null>(null);
  /** O tempo pronto escolhido (em minutos), ou "personalizar" (o horário do dia), ou nada. */
  protected readonly selected = computed(() => (this.chosen() ? this.picked() : null));
  protected readonly dayTime = signal('22:00');
  /** Os tempos prontos do agendamento. */
  protected readonly chips: readonly { readonly minutes: number; readonly label: string }[] = [
    { minutes: 15, label: $localize`:@@tv.power.schedule.quarter-hour:15 min` },
    { minutes: 30, label: $localize`:@@tv.power.schedule.half-hour:30 min` },
    { minutes: 60, label: $localize`:@@tv.power.schedule.one-hour:1 h` },
    { minutes: 120, label: $localize`:@@tv.power.schedule.two-hours:2 h` },
  ];

  /** O tempo que falta para o desligamento agendado ("em 25 min", "em 1 h 5 min"); vazio se já passou. */
  protected readonly remaining = computed<string | null>(() => {
    const active = this.active();
    if (!active) return null;
    const minutes = Math.round((new Date(active.at).getTime() - this.now()) / 60_000);
    if (minutes <= 0) return null;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    if (hours === 0) return $localize`:@@tv.power.schedule.in-minutes:em ${minutes}:minutes: min`;
    return rest === 0
      ? $localize`:@@tv.power.schedule.in-hours:em ${hours}:hours: h`
      : $localize`:@@tv.power.schedule.in-hours-minutes:em ${hours}:hours: h ${rest}:minutes: min`;
  });

  protected toggle(): void {
    this.open.update((open) => !open);
  }

  protected chooseMinutes(minutes: number): void {
    this.picked.set(minutes);
    this.chosen.set(new Date(Date.now() + minutes * 60_000));
  }

  /** "Escolher horário": mostra o campo do horário do dia e já propõe o horário que ele traz. */
  protected chooseCustom(): void {
    this.picked.set('custom');
    this.chooseDayTime();
  }

  protected updateDayTime(event: Event): void {
    this.dayTime.set((event.target as HTMLInputElement).value);
    this.chooseDayTime();
  }

  /** "Desliga às 21:40" do agendamento que vale: só a hora no dia de hoje; com a data quando é outro dia. */
  protected activeTime(active: PendingPowerOff): string {
    const due = new Date(active.at);
    const sameDay = due.toDateString() === new Date().toDateString();
    return new Intl.DateTimeFormat('pt-BR', {
      ...(sameDay ? {} : { dateStyle: 'short' as const }),
      timeStyle: 'short',
      ...(active.timeZone ? { timeZone: active.timeZone } : {}),
    }).format(due);
  }

  protected clock(date: Date): string {
    return clockTime(date);
  }

  private chooseDayTime(): void {
    const [hours, minutes] = this.dayTime().split(':').map(Number);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return;
    const next = new Date();
    next.setHours(hours, minutes, 0, 0);
    if (next.getTime() <= Date.now()) next.setDate(next.getDate() + 1);
    this.chosen.set(next);
  }
}

/** Só a hora (HH:MM) de um instante, no fuso do aparelho. */
export function clockTime(date: Date): string {
  return new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short' }).format(date);
}
