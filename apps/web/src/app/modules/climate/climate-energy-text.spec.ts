import { makeEnergy } from './climate-energy-test-kit';
import { costText, energyText, monthOf, priceOf, priceText } from './climate-energy-text';

/** The space of `Intl` does not break. */
const plain = (text: string | null) => text?.replace(/\s/g, ' ') ?? null;

describe('the words of the energy', () => {
  it.each([
    [0, '0 kWh'],
    [350, '0,35 kWh'],
    [9999, '10 kWh'],
    [42_340, '42,3 kWh'],
    [1_234_500, '1.234,5 kWh'],
  ])('%i Wh is "%s"', (wh, text) => {
    expect(energyText(wh)).toBe(text);
  });

  it('has a cost only with a price', () => {
    expect(plain(costText(42_340, 0.92))).toBe('R$ 38,95');
    expect(costText(42_340, null)).toBeNull();
  });

  it.each([
    ['0,92', 0.92],
    [' 0.9234 ', 0.9234],
    ['10', 10],
    ['', null],
    ['0', undefined],
    ['0,001', undefined],
    ['10,01', undefined],
    ['0,92345', undefined],
    ['-1', undefined],
    ['abc', undefined],
  ])('reads the price "%s" as %s', (typed, price) => {
    expect(priceOf(typed)).toBe(price);
  });

  it('writes the price as it is typed', () => {
    expect([priceText(0.9), priceText(0.9234), priceText(null)]).toEqual(['0,90', '0,9234', '']);
  });

  it('splits the days by month, the newest first', () => {
    const unit = makeEnergy('Sala');
    const current = monthOf(unit, 'current', 1);
    expect(current.energy).toBe('6 kWh');
    expect(current.days.map(({ name, energy, percent }) => [name, energy, percent])).toEqual([
      ['sáb., 03/10', '4 kWh', 100],
      ['qui., 01/10', '2 kWh', 50],
    ]);
    expect(monthOf(unit, 'previous', null).days.map(({ day, cost }) => [day, cost])).toEqual([
      ['2026-09-30', null],
      ['2026-09-29', null],
    ]);
  });

  it('a month without any day is empty, not zero, and the other one keeps its days', () => {
    const unit = makeEnergy('Sala', {
      monthWh: null,
      days: makeEnergy('Sala').days.slice(0, 2),
    });
    expect(monthOf(unit, 'current', 1)).toEqual({ energy: null, cost: null, days: [] });
    expect(monthOf(unit, 'previous', 1).days).toHaveLength(2);
  });

  it('a day of zero stays, without a bar', () => {
    const unit = makeEnergy('Sala', { monthWh: 0, days: [{ day: '2026-10-01', wh: 0 }] });
    const { energy, days } = monthOf(unit, 'current', null);
    expect([energy, days[0].energy, days[0].percent]).toEqual(['0 kWh', '0 kWh', 0]);
  });
});
