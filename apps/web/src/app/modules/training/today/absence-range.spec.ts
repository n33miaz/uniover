import { absenceDays } from './absence-range';

describe('absenceDays', () => {
  it('lists every civil day of the range, both ends included', () => {
    expect(absenceDays('2026-10-30', '2026-11-02')).toEqual([
      '2026-10-30',
      '2026-10-31',
      '2026-11-01',
      '2026-11-02',
    ]);
    expect(absenceDays('2026-10-27', '2026-10-27')).toEqual(['2026-10-27']);
  });

  it('refuses reversed, malformed and oversized ranges', () => {
    expect(absenceDays('2026-11-02', '2026-10-30')).toEqual([]);
    expect(absenceDays('', '2026-10-30')).toEqual([]);
    expect(absenceDays('2026-13-40', '2026-13-41')).toEqual([]);
    expect(absenceDays('2026-01-01', '2028-01-01')).toEqual([]);
  });

  it('refuses an endpoint that is not on the calendar', () => {
    expect(absenceDays('2026-02-30', '2026-03-02')).toEqual([]);
    expect(absenceDays('2026-02-27', '2026-02-29')).toEqual([]);
  });

  it('keeps a real leap day', () => {
    expect(absenceDays('2024-02-29', '2024-02-29')).toEqual(['2024-02-29']);
  });

  it('accepts the inclusive maximum of 366 civil days (leap year)', () => {
    const days = absenceDays('2024-01-01', '2024-12-31');
    expect(days.length).toBe(366);
    expect(days[0]).toBe('2024-01-01');
    expect(days[365]).toBe('2024-12-31');
  });

  it('rejects the immediately larger range of 367 civil days', () => {
    expect(absenceDays('2024-01-01', '2025-01-01')).toEqual([]);
  });
});
