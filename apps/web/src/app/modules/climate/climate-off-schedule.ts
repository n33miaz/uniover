import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';
import { ScheduleClock } from '../../shared/ui/schedule-clock';
import { TvIcon } from '../../shared/ui/tv-icon';
import { duration } from './climate-labels';
import { offAt, timerLimits, type ClimateUnit } from './climate-types';
import { dayField, leftText, pickDay, pickHours, whenText, type ClimatePick } from './climate-when';

/** The minutes of the ready times; a unit gets the ones it accepts. */
const READY = [30, 60, 120, 240, 480, 720];

/**
 * When this unit turns off: a ready time, "Daqui a X Horas" or "Até Data e Hora". It always says the result in words, with the
 * name of the unit, and a time that is set can be changed or cancelled. It only chooses: who uses it sends the request.
 */
@Component({
  selector: 'app-climate-off-schedule',
  imports: [ScheduleClock, TvIcon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'group', 'aria-labelledby': 'climate-later' },
  template: `
    <h3 id="climate-later">
      <ng-container i18n="@@climate.later">Agendar Desligamento</ng-container>
      <span>· {{ unit().name }}</span>
    </h3>
    @if (!unit().can.offTimer) {
      <p class="note" i18n="@@climate.later.none">
        Este ar não tem timer próprio: não dá para marcar a hora de desligar.
      </p>
    } @else {
      @if (active(); as at) {
        <div class="set">
          <app-schedule-clock [active]="true" />
          <p role="status">
            <strong>{{ sentence(at) }}</strong>
            <span>{{ unit().name }} · {{ left(at) }}</span>
          </p>
          <button
            type="button"
            class="ui-btn change"
            [attr.aria-expanded]="changing()"
            [disabled]="busy()"
            (click)="changing.set(!changing())"
            i18n="@@climate.later.change"
          >
            Mudar
          </button>
          <button
            type="button"
            class="ui-btn cancel"
            [disabled]="busy()"
            (click)="cancelled.emit()"
            i18n="@@climate.later.cancel"
          >
            Cancelar
          </button>
        </div>
      }
      @if (!active() || changing()) {
        <div class="times">
          @for (minutes of ready(); track minutes) {
            <button type="button" class="time" [disabled]="busy()" (click)="pickReady(minutes)">
              {{ length(minutes) }}
            </button>
          }
        </div>
        <div class="times ways">
          <button
            type="button"
            class="time"
            [attr.aria-pressed]="way() === 'hours'"
            [disabled]="busy()"
            (click)="open('hours')"
            i18n="@@climate.later.hours"
          >
            Daqui a X Horas
          </button>
          <button
            type="button"
            class="time"
            [attr.aria-pressed]="way() === 'day'"
            [disabled]="busy()"
            (click)="open('day')"
            i18n="@@climate.later.day"
          >
            Até Data e Hora
          </button>
        </div>
        @if (picked(); as picked) {
          <form class="own" (submit)="$event.preventDefault(); confirm()">
            @if (way() === 'hours') {
              <div class="hours">
                <button
                  type="button"
                  class="ui-btn"
                  aria-label="Menos uma hora"
                  i18n-aria-label="@@climate.later.less"
                  (click)="step(-1)"
                >
                  <app-tv-icon name="minus" />
                </button>
                <label>
                  <ng-container i18n="@@climate.later.hours-field">Horas</ng-container>
                  <input
                    class="ui-input"
                    type="number"
                    [attr.inputmode]="'numeric'"
                    min="1"
                    [max]="most()"
                    [value]="hours()"
                    (input)="type(hours, $event)"
                  />
                </label>
                <button
                  type="button"
                  class="ui-btn"
                  aria-label="Mais uma hora"
                  i18n-aria-label="@@climate.later.more"
                  (click)="step(1)"
                >
                  <app-tv-icon name="plus" />
                </button>
              </div>
            } @else {
              <div class="day">
                <label>
                  <ng-container i18n="@@climate.later.day-field">Dia</ng-container>
                  <input
                    class="ui-input"
                    type="date"
                    [min]="today()"
                    [max]="lastDay()"
                    [value]="day()"
                    (input)="type(day, $event)"
                  />
                </label>
                <label>
                  <ng-container i18n="@@climate.later.time-field">Hora</ng-container>
                  <input
                    class="ui-input"
                    type="time"
                    [value]="time()"
                    (input)="type(time, $event)"
                  />
                </label>
              </div>
            }
            <p class="result" role="status" [class.problem]="picked.problem">
              @if (picked.at; as at) {
                <strong>{{ sentence(at) }}</strong>
                <span>{{ unit().name }} · {{ left(at) }}</span>
                @if (limits().step > 1) {
                  <span i18n="@@climate.later.whole">Este ar só conta horas inteiras.</span>
                }
              } @else {
                <strong>{{ picked.problem }}</strong>
              }
            </p>
            <button
              type="submit"
              class="ui-btn primary confirm"
              [disabled]="busy() || !picked.at"
              i18n="@@climate.later.confirm"
            >
              Agendar
            </button>
          </form>
        }
      }
    }
  `,
  styleUrl: './climate-off-schedule.css',
})
export class ClimateOffSchedule {
  readonly unit = input.required<ClimateUnit>();
  readonly now = input.required<number>();
  /** A request is on its way: nothing can be touched. */
  readonly busy = input(false);
  readonly requested = output<Date>();
  readonly cancelled = output<void>();
  /** Something was touched: what was said of the last request is old. */
  readonly touched = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  /** The clock of the page walks slowly: each touch reads the hour again. */
  private readonly moment = linkedSignal(() => Math.max(this.now(), Date.now()));
  protected readonly length = duration;
  protected readonly limits = computed(() => timerLimits(this.unit()));
  protected readonly most = computed(() => Math.floor(this.limits().max / 60));
  protected readonly ready = computed(() => {
    const { max, step } = this.limits();
    return READY.filter((minutes) => minutes <= max && minutes % step === 0);
  });
  protected readonly active = computed(() => offAt(this.unit(), this.now()));
  protected readonly changing = signal(false);
  protected readonly way = signal<'hours' | 'day' | null>(null);
  protected readonly hours = signal('3');
  protected readonly day = signal('');
  protected readonly time = signal('');
  protected readonly today = computed(() => dayField(this.moment()));
  protected readonly lastDay = computed(() => dayField(this.moment() + this.limits().max * 60_000));
  protected readonly picked = computed<ClimatePick | null>(() => this.pick(this.moment()));

  protected sentence(at: Date): string {
    return $localize`:@@climate.later.sentence:Desliga ${whenText(at, this.moment())}:when:`;
  }

  protected left(at: Date): string {
    return leftText(at, this.moment());
  }

  protected open(way: 'hours' | 'day'): void {
    this.touch();
    if (way === 'day') {
      // Two hours from now, on a round quarter: always ahead, and inside the limit of any unit but the shortest.
      const quarter = 15 * 60_000;
      const ahead = Math.min(120, this.limits().max - 15) * 60_000;
      const at = new Date(Math.ceil((this.moment() + ahead) / quarter) * quarter);
      this.day.set(dayField(at.getTime()));
      this.time.set(at.toTimeString().slice(0, 5));
    }
    this.way.set(this.way() === way ? null : way);
  }

  protected type(field: typeof this.hours, event: Event): void {
    this.touch();
    field.set((event.target as HTMLInputElement).value);
  }

  protected step(direction: 1 | -1): void {
    this.touch();
    const from = Math.floor(Number(this.hours())) || 0;
    this.hours.set(String(Math.min(this.most(), Math.max(1, from + direction))));
  }

  protected pickReady(minutes: number): void {
    this.touch();
    this.requested.emit(new Date(this.moment() + minutes * 60_000));
  }

  /** The time may have passed while the sheet was open. */
  protected confirm(): void {
    this.touch();
    const at = this.picked()?.at;
    if (at && !this.busy()) this.requested.emit(at);
  }

  /** The request went through: only the result stays, and the focus goes to it. */
  settle(): void {
    this.changing.set(false);
    this.way.set(null);
    afterNextRender(
      () => this.host.nativeElement.querySelector('button')?.focus({ preventScroll: true }),
      { injector: this.injector },
    );
  }

  private touch(): void {
    this.moment.set(Date.now());
    this.touched.emit();
  }

  private pick(now: number): ClimatePick | null {
    if (this.way() === null) return null;
    return this.way() === 'hours'
      ? pickHours(this.hours(), now, this.limits())
      : pickDay(this.day(), this.time(), now, this.limits());
  }
}
