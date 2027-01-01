import { Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';
import { problemOf } from '../../core/auth/api-problem';
import { registerUnsavedWork } from '../../core/pwa/unsaved-work';
import { durationText, timedModuleName } from '../../shared/usage/usage-text';
import { ModuleUsage, PeopleApi, PersonTime } from './people-api';
import { SettingsGlyph } from './settings-glyph';
import {
  DayRule,
  HourRange,
  LimitsDraft,
  USAGE_SCREEN_OPTIONS,
  WEEK,
  WeekDay,
  draftOf,
  everyDay,
  limitsOf,
  limitsProblem,
  limitsText,
  personProblemText,
  sameDraft,
  sameEveryDay,
  weekDayName,
  withMinutes,
} from './usage-limits';

/**
 * O tempo de uso de uma pessoa num módulo: o que está em vigor numa linha, as escolhas prontas (que valem no toque) e, para
 * quem abre "Ajustar", os minutos e os horários de cada dia. Se a API ainda não conta os minutos do módulo, só os horários.
 *
 * A API troca a lista inteira: os limites do outro módulo vão sempre junto, como estavam.
 */
@Component({
  selector: 'app-person-time-card',
  imports: [SettingsGlyph],
  templateUrl: './person-time-card.html',
  styleUrls: ['./settings-shared.css', './fold.css', './person-time-card.css'],
})
export class PersonTimeCard {
  private readonly api = inject(PeopleApi);
  private readonly options = inject(USAGE_SCREEN_OPTIONS);

  readonly personId = input.required<string>();
  readonly time = input.required<PersonTime>();
  readonly usage = input.required<ModuleUsage>();
  readonly changed = output<PersonTime>();

  protected readonly presets = this.options.presets;
  protected readonly extras = this.options.extras;
  protected readonly maxRanges = this.options.maxHourRanges;
  protected readonly duration = durationText;
  protected readonly dayName = weekDayName;

  protected readonly name = computed(() => timedModuleName(this.usage().module));
  protected readonly id = computed(() => this.usage().module.replace(':', '-'));
  protected readonly inForce = computed(() => limitsText(this.usage().limits));
  private readonly saved = computed(() => draftOf(this.usage().limits));
  protected readonly free = computed(() => this.usage().limits.length === 0);

  protected readonly draft = linkedSignal<LimitsDraft>(() => this.saved());
  protected readonly byDay = linkedSignal(() => !sameEveryDay(this.saved()));
  protected readonly days = computed<readonly WeekDay[]>(() => (this.byDay() ? WEEK : [WEEK[0]]));
  protected readonly dirty = computed(() => !sameDraft(this.draft(), this.saved()));
  protected readonly problem = computed(() => limitsProblem(this.draft()));

  protected readonly busy = signal(false);
  protected readonly note = signal<{ text: string; bad: boolean } | null>(null);

  /** A escolha pronta que está em vigor: os mesmos minutos em todos os dias. */
  protected readonly preset = computed(() => {
    const saved = this.saved();
    const { minutes } = saved[WEEK[0]];
    return WEEK.every((day) => saved[day].minutes === minutes) ? minutes : null;
  });

  /** Só há o que aumentar com limite de minutos hoje. */
  protected readonly canGive = computed(
    () => this.usage().measured && this.usage().minutesLeftToday != null,
  );
  protected readonly today = computed(() => {
    const { minutesUsedToday, minutesLeftToday, extraMinutesToday, measured } = this.usage();
    if (!measured) return null;
    const used = durationText(Number(minutesUsedToday));
    if (minutesLeftToday == null) return $localize`:@@settings.time.used:Hoje: ${used}:used:.`;
    const left = durationText(Number(minutesLeftToday));
    const extra = Number(extraMinutesToday);
    return extra > 0
      ? $localize`:@@settings.time.used-left-extra:Hoje: ${used}:used:. Restam ${left}:left:, já com ${durationText(extra)}:extra: a mais.`
      : $localize`:@@settings.time.used-left:Hoje: ${used}:used:. Restam ${left}:left:.`;
  });

  constructor() {
    registerUnsavedWork(() => this.dirty());
  }

  protected pick(minutes: number | null): void {
    const next =
      minutes === null
        ? everyDay({ minutes: null, hours: [] })
        : withMinutes(this.saved(), minutes);
    void this.send(next);
  }

  protected save(event: Event): void {
    event.preventDefault();
    if (this.dirty() && !this.problem()) void this.send(this.draft());
  }

  protected setByDay(byDay: boolean): void {
    this.byDay.set(byDay);
    // De volta a "Todos os Dias", o primeiro dia vale para a semana: é o que o formulário mostra.
    if (!byDay) this.draft.update((draft) => everyDay(draft[WEEK[0]]));
  }

  protected setMinutes(day: WeekDay, field: HTMLInputElement): void {
    const typed = field.validity?.badInput ? NaN : field.value === '' ? null : Number(field.value);
    this.edit(day, (rule) => ({ ...rule, minutes: typed }));
  }

  protected addRange(day: WeekDay): void {
    this.edit(day, (rule) => ({ ...rule, hours: [...rule.hours, this.options.newRange] }));
  }

  protected removeRange(day: WeekDay, index: number): void {
    this.edit(day, (rule) => ({ ...rule, hours: rule.hours.filter((_, at) => at !== index) }));
  }

  /** O relógio do aparelho não tem 24:00: no fim, meia-noite é o fim do dia. */
  protected setHour(day: WeekDay, index: number, side: keyof HourRange, value: string): void {
    const clock = side === 'to' && value === '00:00' ? '24:00' : value.slice(0, 5);
    this.edit(day, (rule) => ({
      ...rule,
      hours: rule.hours.map((range, at) => (at === index ? { ...range, [side]: clock } : range)),
    }));
  }

  protected clock(value: string): string {
    return value === '24:00' ? '00:00' : value;
  }

  protected minutesLabel(day: WeekDay): string {
    return this.byDay()
      ? $localize`:@@settings.time.minutes-of:Minutos em ${weekDayName(day)}:day:`
      : $localize`:@@settings.time.minutes-each:Minutos por dia`;
  }

  protected giveLabel(minutes: number): string {
    return $localize`:@@settings.time.give:Mais ${durationText(minutes)}:time: hoje`;
  }

  protected async give(minutes: number): Promise<void> {
    await this.run(
      () => this.api.giveMinutes(this.personId(), this.usage().module, minutes),
      $localize`:@@settings.time.given:Mais ${durationText(minutes)}:time: hoje.`,
    );
  }

  private edit(day: WeekDay, change: (rule: DayRule) => DayRule): void {
    this.note.set(null);
    this.draft.update((draft) => {
      const rule = change(draft[day]);
      return this.byDay() ? { ...draft, [day]: rule } : everyDay(rule);
    });
  }

  private async send(draft: LimitsDraft): Promise<void> {
    const modules = this.time().modules.map(({ module, limits }) => ({
      module,
      days: limitsOf(module === this.usage().module ? draft : draftOf(limits)),
    }));
    await this.run(
      () =>
        this.api.setLimits(
          this.personId(),
          modules.filter(({ days }) => days.length > 0),
        ),
      $localize`:@@settings.time.saved:Limite salvo.`,
    );
  }

  private async run(change: () => Promise<PersonTime>, done: string): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.note.set(null);
    try {
      this.changed.emit(await change());
      this.note.set({ text: done, bad: false });
    } catch (error) {
      this.note.set({ text: personProblemText(problemOf(error)), bad: true });
    } finally {
      this.busy.set(false);
    }
  }
}
