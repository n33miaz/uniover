import type { ModuleUsage, PersonTime } from './people-api';

/** O uso de um módulo como a API o devolve, para os testes mudarem só o que importa. */
export function moduleUsage(module: 'tv' | 'pc', over: Partial<ModuleUsage> = {}): ModuleUsage {
  return {
    module: `module:${module}`,
    measured: true,
    open: true,
    reason: null,
    opensAt: null,
    closesAt: null,
    warning: false,
    minutesUsedToday: 0,
    minutesLeftToday: null,
    extraMinutesToday: 0,
    minutesLast7Days: 0,
    minutesLast30Days: 0,
    days: [],
    limits: [],
    timesClosed: { last7Days: 0, last30Days: 0 },
    extraMinutes: { last7Days: 0, last30Days: 0 },
    ...over,
  };
}

export function personTime(...modules: ModuleUsage[]): PersonTime {
  return { timeZone: 'America/Sao_Paulo', lastActivityAt: null, modules, devices: [] };
}
