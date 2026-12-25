import { InjectionToken } from '@angular/core';
import type { components } from '../../core/api/generated/schema';
import { ApiProblem } from '../../core/auth/api-problem';

export type DayLimit = Readonly<components['schemas']['UsageDayLimit']>;

export const WEEK = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;
export type WeekDay = (typeof WEEK)[number];

export interface HourRange {
  readonly from: string;
  readonly to: string;
}

/** O que um dia permite: minutos (`null`: sem limite) e horários (nenhum: o dia todo). */
export interface DayRule {
  readonly minutes: number | null;
  readonly hours: readonly HourRange[];
}

export type LimitsDraft = Readonly<Record<WeekDay, DayRule>>;

export interface UsageScreenOptions {
  /** Os tempos prontos, em minutos por dia. */
  readonly presets: readonly number[];
  /** O que "Mais Tempo Hoje" oferece, em minutos. */
  readonly extras: readonly number[];
  /** Quantos horários separados um dia aceita (o mesmo padrão da API). */
  readonly maxHourRanges: number;
  /** O horário que um dia ganha ao tocar em "Adicionar Horário". */
  readonly newRange: HourRange;
}

export const USAGE_SCREEN_OPTIONS = new InjectionToken<UsageScreenOptions>('USAGE_SCREEN_OPTIONS', {
  providedIn: 'root',
  factory: () => ({
    presets: [60, 120, 180],
    extras: [15, 30, 60],
    maxHourRanges: 4,
    newRange: { from: '08:00', to: '22:00' },
  }),
});

const DAY_MINUTES = 1440;
const FREE: DayRule = { minutes: null, hours: [] };

export function weekDayName(day: WeekDay): string {
  switch (day) {
    case 'monday':
      return $localize`:@@settings.time.day.monday:Segunda`;
    case 'tuesday':
      return $localize`:@@settings.time.day.tuesday:Terça`;
    case 'wednesday':
      return $localize`:@@settings.time.day.wednesday:Quarta`;
    case 'thursday':
      return $localize`:@@settings.time.day.thursday:Quinta`;
    case 'friday':
      return $localize`:@@settings.time.day.friday:Sexta`;
    case 'saturday':
      return $localize`:@@settings.time.day.saturday:Sábado`;
    case 'sunday':
      return $localize`:@@settings.time.day.sunday:Domingo`;
  }
}

/** As três primeiras letras, como num calendário ("seg", "sáb"). */
const short = (day: WeekDay) => weekDayName(day).slice(0, 3).toLocaleLowerCase('pt-BR');

const capitalized = (text: string) => text.charAt(0).toLocaleUpperCase('pt-BR') + text.slice(1);

const listed = (parts: readonly string[]) =>
  new Intl.ListFormat('pt-BR', { type: 'conjunction' }).format(parts);

export function durationText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return $localize`:@@settings.time.minutes:${rest}:minutes: min`;
  if (rest === 0) return $localize`:@@settings.time.hours:${hours}:hours: h`;
  return $localize`:@@settings.time.hours-minutes:${hours}:hours: h ${rest}:minutes: min`;
}

/** "08:00" vira "8h" e "08:30" vira "8h30". */
function clockText(clock: string): string {
  const [hour, minute] = clock.split(':');
  return `${Number(hour)}h${minute === '00' ? '' : minute}`;
}

function hoursText(hours: readonly HourRange[]): string {
  return listed(
    hours.map(
      ({ from, to }) =>
        $localize`:@@settings.time.range:das ${clockText(from)}:from: às ${clockText(to)}:to:`,
    ),
  );
}

/** O que um dia permite, em poucas palavras. */
export function dayRuleText({ minutes, hours }: DayRule): string {
  if (minutes === 0) return $localize`:@@settings.time.closed:fechado`;
  const parts = [
    ...(minutes === null ? [] : [durationText(minutes)]),
    ...(hours.length === 0 ? [] : [hoursText(hours)]),
  ];
  return parts.join(', ') || $localize`:@@settings.time.free:sem limite`;
}

const sameRule = (a: DayRule, b: DayRule) =>
  a.minutes === b.minutes && JSON.stringify(a.hours) === JSON.stringify(b.hours);

export function sameEveryDay(draft: LimitsDraft): boolean {
  return WEEK.every((day) => sameRule(draft[day], draft[WEEK[0]]));
}

export function sameDraft(a: LimitsDraft, b: LimitsDraft): boolean {
  return WEEK.every((day) => sameRule(a[day], b[day]));
}

/** Os limites que a API devolveu, com um lugar para cada dia da semana. */
export function draftOf(limits: readonly DayLimit[]): LimitsDraft {
  const rule = (day: WeekDay): DayRule => {
    const found = limits.find((limit) => limit.day === day);
    if (!found) return FREE;
    return {
      minutes: found.minutes == null ? null : Number(found.minutes),
      hours: (found.hours ?? []).map(({ from, to }) => ({ from: from ?? '', to: to ?? '' })),
    };
  };
  return Object.fromEntries(WEEK.map((day) => [day, rule(day)])) as Record<WeekDay, DayRule>;
}

/** O que vai para a API: só os dias que têm algum limite. */
export function limitsOf(
  draft: LimitsDraft,
): { day: string; minutes: number | null; hours: { from: string; to: string }[] }[] {
  return WEEK.filter((day) => !sameRule(draft[day], FREE)).map((day) => ({
    day,
    minutes: draft[day].minutes,
    hours: draft[day].hours.map(({ from, to }) => ({ from, to })),
  }));
}

export function everyDay(rule: DayRule): LimitsDraft {
  return Object.fromEntries(WEEK.map((day) => [day, rule])) as Record<WeekDay, DayRule>;
}

/** Os mesmos minutos em todos os dias; os horários de cada dia ficam. */
export function withMinutes(draft: LimitsDraft, minutes: number | null): LimitsDraft {
  return Object.fromEntries(
    WEEK.map((day) => [day, { ...draft[day], minutes }]),
  ) as unknown as LimitsDraft;
}

/** Dias seguidos com a mesma regra: "seg a sex"; dois ou soltos: "sáb e dom", "seg e qua". */
function daysText(days: readonly WeekDay[]): string {
  const runs: WeekDay[][] = [];
  for (const day of days) {
    const run = runs.at(-1);
    if (run && WEEK.indexOf(run[run.length - 1]) + 1 === WEEK.indexOf(day)) run.push(day);
    else runs.push([day]);
  }
  return listed(
    runs.flatMap((run) =>
      run.length > 2
        ? [
            $localize`:@@settings.time.days:${short(run[0])}:from: a ${short(run[run.length - 1])}:to:`,
          ]
        : run.map(short),
    ),
  );
}

/** Os limites em vigor numa linha: "2 h por dia, das 8h às 22h". */
export function limitsText(limits: readonly DayLimit[]): string {
  const draft = draftOf(limits);
  if (sameEveryDay(draft)) {
    const { minutes, hours } = draft[WEEK[0]];
    if (!minutes) return capitalized(dayRuleText(draft[WEEK[0]]));
    const perDay = $localize`:@@settings.time.per-day:${durationText(minutes)}:time: por dia`;
    return hours.length === 0 ? perDay : `${perDay}, ${hoursText(hours)}`;
  }
  const groups: WeekDay[][] = [];
  for (const day of WEEK) {
    const group = groups.find(([first]) => sameRule(draft[first], draft[day]));
    if (group) group.push(day);
    else groups.push([day]);
  }
  return groups
    .map((days) => `${capitalized(daysText(days))}: ${dayRuleText(draft[days[0]])}`)
    .join('. ');
}

/** O que a API recusaria neste formulário, em palavras; `null` se está tudo certo. */
export function limitsProblem(draft: LimitsDraft): string | null {
  for (const day of WEEK) {
    const { minutes, hours } = draft[day];
    if (
      minutes !== null &&
      !(Number.isInteger(minutes) && minutes >= 0 && minutes <= DAY_MINUTES)
    ) {
      return $localize`:@@settings.time.problem.minutes:Os minutos vão de 0 a 1440, sem vírgula.`;
    }
    for (const [index, { from, to }] of hours.entries()) {
      if (!from || !to) {
        return $localize`:@@settings.time.problem.empty:Preencha o começo e o fim de cada horário.`;
      }
      if (from >= to) {
        return $localize`:@@settings.time.problem.order:Cada horário termina depois de começar.`;
      }
      if (index > 0 && from < hours[index - 1].to) {
        return $localize`:@@settings.time.problem.cross:Os horários do mesmo dia se cruzam ou estão fora de ordem.`;
      }
    }
  }
  return null;
}

/** Por que uma mudança numa pessoa não valeu. */
export function personProblemText(problem: ApiProblem | null): string {
  if (problem?.isNetwork) {
    return $localize`:@@settings.person.error.network:Sem conexão. Nada mudou.`;
  }
  switch (problem?.kind) {
    case 'step-up-required':
      return $localize`:@@settings.person.error.unconfirmed:Faltou confirmar com a passkey. Nada mudou.`;
    case 'person-protected':
      return $localize`:@@settings.person.error.protected:Só o dono pode mudar esta conta.`;
    case 'person-blocked':
      return $localize`:@@settings.person.error.blocked:Esta conta está sem acesso. Retome o acesso antes.`;
    case 'guest-revoked':
      return $localize`:@@settings.person.error.revoked:O acesso desta pessoa já foi removido.`;
    case 'usage-no-minutes':
      return $localize`:@@settings.person.error.no-minutes:Hoje não há limite de minutos para aumentar.`;
  }
  switch (problem?.status) {
    case 404:
      return $localize`:@@settings.person.error.gone:Esta pessoa não está mais na lista.`;
    case 429:
      return $localize`:@@settings.person.error.rate:Muitas mudanças seguidas. Espere um pouco.`;
    default:
      return $localize`:@@settings.person.error.failed:Não foi possível mudar agora. Tente de novo.`;
  }
}
