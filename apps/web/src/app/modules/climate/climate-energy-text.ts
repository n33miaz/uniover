import { dateOf } from '../../shared/usage/usage-text';
import type { ClimateUnitEnergy } from './climate-energy-store';

/** The limits of the API for the price of a kWh are 0.01 and 10, with four decimals. */
const PRICE = /^\d{1,2}(?:[.,]\d{1,4})?$/;

const LARGE = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const SMALL = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const MONEY = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const TYPED = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
const DAY = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'short',
  day: '2-digit',
  month: '2-digit',
});
const DATE = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });

/** "42,3 kWh"; a small one has one more digit. */
export function energyText(wh: number): string {
  const kwh = wh / 1000;
  return `${(kwh < 10 ? SMALL : LARGE).format(kwh)} kWh`;
}

/** What the energy costs, or `null` without a price. */
export function costText(wh: number, price: number | null): string | null {
  return price === null ? null : MONEY.format((wh / 1000) * price);
}

/** The price as it is typed: "0,92". */
export const priceText = (price: number | null) => (price === null ? '' : TYPED.format(price));

/** The typed price: `null` erases it, and `undefined` is not a price the API takes. */
export function priceOf(text: string): number | null | undefined {
  const typed = text.trim();
  if (typed === '') return null;
  const price = PRICE.test(typed) ? Number(typed.replace(',', '.')) : 0;
  return price >= 0.01 && price <= 10 ? price : undefined;
}

export const dateText = (day: string) => DATE.format(dateOf(day));

/**
 * One of the two months the API tells, in words, its days from the newest to the oldest. No day counted is `null`, not zero, and
 * a day the maker did not count is not in the list.
 */
export function monthOf(
  unit: ClimateUnitEnergy,
  which: 'current' | 'previous',
  price: number | null,
) {
  const total = which === 'current' ? unit.monthWh : unit.previousMonthWh;
  if (total === null) return { energy: null, cost: null, days: [] };
  // The sums tell which months have days, so the clock of this device does not decide it.
  const months = unit.days.map(({ day }) => day.slice(0, 7));
  const month = which === 'current' ? months.at(-1) : months[0];
  const days = unit.days
    .filter(({ day }) => day.startsWith(month ?? ''))
    .map(({ day, wh }) => ({ day, wh: Number(wh) }))
    .reverse();
  const most = Math.max(1, ...days.map(({ wh }) => wh));
  return {
    energy: energyText(Number(total)),
    cost: costText(Number(total), price),
    days: days.map(({ day, wh }) => ({
      day,
      name: DAY.format(dateOf(day)),
      energy: energyText(wh),
      cost: costText(wh, price),
      /** Of the day that used the most in the month. */
      percent: (wh / most) * 100,
    })),
  };
}
