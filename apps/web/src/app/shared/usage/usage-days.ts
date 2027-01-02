import type { components } from '../../core/api/generated/schema';
import { dateOf } from './usage-text';

/** What the head of a family sees of a member, and the member too: the numbers come from the same reading. */
export type FamilyTime = Readonly<components['schemas']['FamilyTime']>;
export type FamilyModuleUsage = Readonly<components['schemas']['FamilyModuleUsage']>;

export interface UsageDay {
  /** `yyyy-MM-dd`, in the time zone of who used. */
  readonly day: string;
  readonly name: string;
  readonly short: string;
  readonly minutes: number;
  /** How much of the day with the most use it is, from 0 to 1. */
  readonly level: number;
  readonly modules: readonly { readonly module: string; readonly minutes: number }[];
}

const WEEK = 7;
const LONG = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' });
const SHORT = new Intl.DateTimeFormat('pt-BR', { weekday: 'short' });
const DATE = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });

const iso = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');

/** The day of `now` where the person is; where the device is, without a time zone that this browser knows. */
function todayIn(timeZone: string | null, now: Date): string {
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: timeZone ?? undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const part = (type: string) => parts.find((item) => item.type === type)?.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch {
    return iso(now);
  }
}

function nameOf(date: Date): string {
  const name = LONG.format(date).replace('-feira', '');
  return `${name.charAt(0).toLocaleUpperCase('pt-BR')}${name.slice(1)}, ${DATE.format(date)}`;
}

/** The last seven days of the measured modules, the oldest first and today at the end. */
export function weekOf(usage: FamilyTime, now: Date): UsageDay[] {
  const today = todayIn(usage.timeZone, now);
  const measured = usage.modules.filter((module) => module.measured);
  const days = Array.from({ length: WEEK }, (_, at) => {
    const date = dateOf(today);
    date.setDate(date.getDate() - (WEEK - 1 - at));
    const day = iso(date);
    const modules = measured.map(({ module, minutesUsedToday, days: used }) => ({
      module,
      minutes: Number(
        day === today ? minutesUsedToday : (used.find((one) => one.day === day)?.minutes ?? 0),
      ),
    }));
    return {
      day,
      name: day === today ? $localize`:@@usage.week.today:Hoje` : nameOf(date),
      short:
        day === today
          ? $localize`:@@usage.week.today-short:hoje`
          : SHORT.format(date).replace('.', ''),
      minutes: modules.reduce((sum, { minutes }) => sum + minutes, 0),
      modules,
    };
  });
  const most = Math.max(1, ...days.map(({ minutes }) => minutes));
  return days.map((day) => ({ ...day, level: day.minutes / most }));
}
