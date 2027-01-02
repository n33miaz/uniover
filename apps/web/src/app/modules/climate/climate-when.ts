import { duration, minutesLeft } from './climate-labels';
import type { ClimateTimerLimits } from './climate-types';

const DAY_MS = 86_400_000;
const LONG_DAY = new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'long' });
const WEEKDAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'long' });
/** "às" and its hour never part at the end of a line. */
const NBSP = '\u00a0';

const two = (value: number) => String(value).padStart(2, '0');
const weekday = (date: Date) => WEEKDAY.format(date).replace('-feira', '');

/** The days from today to `at`, by the calendar of the person: a day of 23 or 25 hours is still one. */
function daysAhead(at: Date, now: number): number {
  const start = (value: Date) => new Date(value).setHours(0, 0, 0, 0);
  return Math.round((start(at) - start(new Date(now))) / DAY_MS);
}

/** "hoje às 23:30", "amanhã à 1:00", "sábado, 9 de janeiro, às 7:00". Midnight names both days: alone it may be either one. */
export function whenText(at: Date, now: number): string {
  const days = daysAhead(at, now);
  const day = `${weekday(at)}, ${LONG_DAY.format(at)}`;
  if (at.getHours() === 0 && at.getMinutes() === 0) {
    const before = weekday(new Date(at.getTime() - 3_600_000));
    return days === 1
      ? $localize`:@@climate.when.midnight-today:à meia-noite de hoje para amanhã`
      : $localize`:@@climate.when.midnight:à meia-noite de ${before}:before: para ${day}:day:`;
  }
  const hour = `${at.getHours() === 1 ? 'à' : 'às'}${NBSP}${at.getHours()}:${two(at.getMinutes())}`;
  if (days === 0) return $localize`:@@climate.when.today:hoje ${hour}:hour:`;
  return days === 1
    ? $localize`:@@climate.when.tomorrow:amanhã ${hour}:hour:`
    : $localize`:@@climate.when.day:${day}:day:, ${hour}:hour:`;
}

/** "em 1 h 30 min". */
export function leftText(at: Date, now: number): string {
  return $localize`:@@climate.when.left:em ${duration(minutesLeft(at, now))}:left:`;
}

/** A moment that the unit accepts, or why there is none. */
export type ClimatePick =
  | { readonly at: Date; readonly problem?: undefined }
  | { readonly at?: undefined; readonly problem: string };

/** The nearest time that the unit counts: inside its limit and on its step. */
export function fitMinutes(minutes: number, { max, step }: ClimateTimerLimits): number {
  return Math.min(max, Math.max(step, Math.round(minutes / step) * step));
}

export function pickHours(text: string, now: number, { max }: ClimateTimerLimits): ClimatePick {
  const hours = text.trim() === '' ? NaN : Number(text);
  const most = Math.floor(max / 60);
  return Number.isInteger(hours) && hours >= 1 && hours <= most
    ? { at: new Date(now + hours * 3_600_000) }
    : { problem: $localize`:@@climate.when.hours:Use de 1 a ${most}:most: horas.` };
}

/** The day and the hour of two fields, in the time zone of the device. */
export function pickDay(
  day: string,
  time: string,
  now: number,
  limits: ClimateTimerLimits,
): ClimatePick {
  const at = new Date(`${day}T${time}`);
  if (!day || !time || Number.isNaN(at.getTime()))
    return { problem: $localize`:@@climate.when.missing:Escolha o dia e a hora.` };
  if (at.getTime() <= now)
    return { problem: $localize`:@@climate.when.past:Essa hora já passou. Escolha outra.` };
  const last = new Date(now + limits.max * 60_000);
  if (at > last)
    return {
      problem: $localize`:@@climate.when.far:Este ar aceita até ${whenText(last, now)}:last:.`,
    };
  if (limits.step === 1) return { at };
  const minutes = fitMinutes((at.getTime() - now) / 60_000, limits);
  return { at: new Date(now + minutes * 60_000) };
}

/** The value of a field of day. */
export function dayField(at: number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
