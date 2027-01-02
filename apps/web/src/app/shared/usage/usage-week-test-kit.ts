import type { FamilyModuleUsage, FamilyTime } from './usage-days';

/** The use of one module as the API gives it, so that a test changes only what matters. */
export function familyModule(
  module: 'tv' | 'pc',
  over: Partial<FamilyModuleUsage> = {},
): FamilyModuleUsage {
  return {
    module: `module:${module}`,
    measured: true,
    minutesUsedToday: 0,
    minutesLast7Days: 0,
    minutesLast30Days: 0,
    days: [],
    ...over,
  };
}

export function familyTime(...modules: FamilyModuleUsage[]): FamilyTime {
  return { timeZone: 'America/Sao_Paulo', lastActivityAt: null, modules, devices: [] };
}
