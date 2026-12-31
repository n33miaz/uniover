import { formatDay, formatMoney, formatQuantity, moneyField } from './shopping-format';

// Intl separates the currency symbol with a non-breaking space.
const NBSP = '\u00a0';

describe('formatMoney', () => {
  it.each([
    [0, '0,00'],
    [42, '42,00'],
    [5.49, '5,49'],
    [1234.5, '1.234,50'],
  ])('formats %s as BRL', (value, amount) => {
    expect(formatMoney(value)).toBe(`R$${NBSP}${amount}`);
  });
});

describe('formatDay', () => {
  // Local times at noon keep the calendar day stable in every time zone.
  const now = new Date(2026, 5, 15, 12);

  it.each([null, undefined, ''])('returns an empty string for %j', (iso) => {
    expect(formatDay(iso, now)).toBe('');
  });

  it('omits the year of a date in the current year', () => {
    expect(formatDay('2026-11-12T12:00:00', now)).toBe('12 de nov.');
  });

  it('includes the year of a date in another year', () => {
    expect(formatDay('2025-11-12T12:00:00', now)).toBe('12 de nov. de 2025');
  });

  // Strings without an offset are read as local time, on both sides of midnight.
  it.each([
    ['2025-12-31T23:59:59', '31 de dez. de 2025'],
    ['2026-01-01T00:00:00', '1 de jan.'],
  ])('formats %s as %s on the first day of the year', (iso, expected) => {
    expect(formatDay(iso, new Date(2026, 0, 1, 12))).toBe(expected);
  });
});

describe('formatQuantity', () => {
  it('keeps an integer as is', () => {
    expect(formatQuantity(2)).toBe('2');
  });

  it('rounds to three decimal places with a decimal comma', () => {
    expect(formatQuantity(1.23456)).toBe('1,235');
  });

  it('appends the unit when there is one', () => {
    expect(formatQuantity(1.5, 'kg')).toBe('1,5 kg');
  });

  it.each([null, undefined, ''])('leaves the amount alone when the unit is %j', (unit) => {
    expect(formatQuantity(1.5, unit)).toBe('1,5');
  });
});

describe('moneyField', () => {
  it.each([null, undefined])('returns an empty string for %s', (value) => {
    expect(moneyField(value)).toBe('');
  });

  it.each([
    [0, '0,00'],
    [7, '7,00'],
    [5.4, '5,40'],
    [5.499, '5,50'],
    [1234.5, '1234,50'],
  ])('formats %s as %s', (value, expected) => {
    expect(moneyField(value)).toBe(expected);
  });
});
