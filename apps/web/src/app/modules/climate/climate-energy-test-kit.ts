import type { ClimateUnitEnergy } from './climate-energy-store';

/** The made-up energy of a unit that counts it, with a day of this month that the maker did not count. */
export function makeEnergy(id: string, rest: Partial<ClimateUnitEnergy> = {}): ClimateUnitEnergy {
  return {
    id,
    name: id,
    supported: true,
    monthWh: 6000,
    previousMonthWh: 2500,
    days: [
      { day: '2026-09-29', wh: 1500 },
      { day: '2026-09-30', wh: 1000 },
      { day: '2026-10-01', wh: 2000 },
      { day: '2026-10-03', wh: 4000 },
    ],
    readUntil: '2026-10-03',
    ...rest,
  };
}
