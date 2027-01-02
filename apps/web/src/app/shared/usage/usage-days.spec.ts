import { weekOf } from './usage-days';
import { familyModule, familyTime } from './usage-week-test-kit';

/** A Wednesday, 23:30 in São Paulo and already Thursday in UTC. */
const NIGHT = new Date('2026-12-10T02:30:00Z');

describe('weekOf', () => {
  it('has the last seven days of the person, the oldest first, and today at the end', () => {
    const week = weekOf(familyTime(familyModule('tv')), NIGHT);
    expect(week.map(({ day }) => day)).toEqual([
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
    ]);
    expect(week.at(-1)).toMatchObject({ name: 'Hoje', short: 'hoje' });
    expect(week.at(-2)).toMatchObject({ name: 'Terça, 08/12', short: 'ter' });
  });

  it('adds the measured modules of each day and says how much of the tallest day it is', () => {
    const usage = familyTime(
      familyModule('tv', {
        minutesUsedToday: 30,
        days: [
          { day: '2026-12-08', minutes: 100 },
          { day: '2026-12-09', minutes: 30 },
        ],
      }),
      familyModule('pc', {
        minutesUsedToday: '20',
        days: [
          { day: '2026-12-09', minutes: '20' },
          { day: '2026-11-20', minutes: 900 },
        ],
      }),
    );
    const week = weekOf(usage, NIGHT);
    expect(week.at(-1)).toMatchObject({ minutes: 50, level: 0.5 });
    expect(week.at(-1)?.modules).toEqual([
      { module: 'module:tv', minutes: 30 },
      { module: 'module:pc', minutes: 20 },
    ]);
    expect(week.at(-2)).toMatchObject({ minutes: 100, level: 1 });
    expect(week[0]).toMatchObject({ minutes: 0, level: 0 });
  });

  it('leaves out a module that is not measured', () => {
    const usage = familyTime(
      familyModule('tv', { minutesUsedToday: 10 }),
      familyModule('pc', { measured: false }),
    );
    const today = weekOf(usage, NIGHT).at(-1);
    expect(today?.modules).toEqual([{ module: 'module:tv', minutes: 10 }]);
  });

  it('uses the time zone of the device when the one of the answer is not known here', () => {
    const usage = { ...familyTime(familyModule('tv')), timeZone: 'Nowhere/Here' };
    expect(weekOf(usage, NIGHT)).toHaveLength(7);
  });

  it('draws the week of an answer without a time zone', () => {
    const usage = { ...familyTime(familyModule('tv')), timeZone: null };
    expect(weekOf(usage, NIGHT)).toHaveLength(7);
  });
});
