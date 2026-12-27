import type { ClimateUnit } from './climate-types';

/** What a unit answers in a mode that accepts no temperature. */
export const NO_LIMITS = { min: null, max: null, step: null };

/** A made-up unit; `state` and `can` take only what differs. */
export function makeUnit(
  id: string,
  {
    state,
    can,
    ...rest
  }: Partial<Omit<ClimateUnit, 'state' | 'can'>> & {
    state?: Partial<ClimateUnit['state']>;
    can?: Partial<ClimateUnit['can']>;
  } = {},
): ClimateUnit {
  return {
    id,
    name: id,
    online: true,
    ...rest,
    state: {
      power: true,
      mode: 'cool',
      target: 23,
      current: 27,
      fan: 'auto',
      offInMinutes: null,
      readAt: new Date().toISOString(),
      ...state,
    },
    can: {
      modes: ['auto', 'fan', 'dry', 'heat', 'cool'],
      fan: ['high', 'medium', 'low', 'auto'],
      min: 16,
      max: 30,
      step: 1,
      offTimer: true,
      ...can,
    },
  };
}
