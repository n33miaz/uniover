import type { ClimateControl, ClimateUnit } from './climate-types';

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

const POWER: ClimateControl = {
  id: 'power',
  kind: 'switch',
  place: 'main',
  label: 'Ligado',
  value: true,
};

/** A unit that only cools: five winds, and nothing the page did not have. */
export const cools = () =>
  makeUnit('Sala', {
    state: { target: 19, current: 25 },
    can: { modes: ['fan', 'cool', 'dry'], min: 18, offTimer: false },
    controls: [
      POWER,
      {
        id: 'mode',
        kind: 'choice',
        place: 'main',
        label: 'Modo',
        value: 'cool',
        options: [
          { id: 'cool', label: 'Frio' },
          { id: 'dry', label: 'Seco' },
          { id: 'fan', label: 'Vento' },
        ],
      },
      {
        id: 'target',
        kind: 'range',
        place: 'main',
        label: 'Temperatura',
        value: 19,
        min: 18,
        max: 30,
        step: 1,
        unit: 'C',
      },
      {
        id: 'fan',
        kind: 'choice',
        place: 'air',
        label: 'Vento',
        value: 'auto',
        options: [
          { id: 'auto', label: 'Auto' },
          { id: 'breeze', label: 'Leve' },
          { id: 'low', label: '1' },
          { id: 'medium', label: '2' },
          { id: 'high', label: '3' },
        ],
      },
    ],
  });

/** A unit that also heats, in a mode without degrees. */
export const heats = () =>
  makeUnit('Quarto', {
    state: { mode: 'dry', target: null, current: 21.5, fan: 'low', offInMinutes: 90 },
    can: { modes: ['cool', 'heat', 'dry'], fan: ['low', 'high'], ...NO_LIMITS },
    controls: [
      POWER,
      {
        id: 'mode',
        kind: 'choice',
        place: 'main',
        label: 'Modo',
        value: 'dry',
        options: [
          { id: 'cool', label: 'Frio' },
          { id: 'heat', label: 'Quente' },
          { id: 'dry', label: 'Seco' },
        ],
      },
      {
        id: 'target',
        kind: 'range',
        place: 'main',
        label: 'Temperatura',
        value: null,
        min: 16,
        max: 30,
        step: 0.5,
        unit: 'C',
        blocked: 'Só no Frio e no Quente',
      },
      {
        id: 'fan',
        kind: 'choice',
        place: 'air',
        label: 'Vento',
        value: 'low',
        options: [
          { id: 'low', label: '1' },
          { id: 'high', label: '2' },
        ],
      },
      { id: 'swingVertical', kind: 'switch', place: 'air', label: 'Swing V', value: false },
      { id: 'offTimer', kind: 'timer', place: 'time', label: 'Off timer', value: 90, max: 1440 },
    ],
  });

/** A unit with four ways of air. `value` and `blocked` are what a unit that is off answers. */
export function fourWays(power: boolean): ClimateUnit {
  const blocked = power ? {} : { blocked: 'Ligue o ar' };
  return makeUnit('Loja', {
    state: { power, fan: 'high' },
    can: { modes: ['cool', 'dry'], fan: ['low', 'high'], min: 18 },
    controls: [
      { ...POWER, value: power },
      {
        id: 'mode',
        kind: 'choice',
        place: 'main',
        label: 'Modo',
        value: 'cool',
        options: [
          { id: 'cool', label: 'Frio' },
          { id: 'dry', label: 'Seco' },
        ],
        ...blocked,
      },
      {
        id: 'target',
        kind: 'range',
        place: 'main',
        label: 'Temperatura',
        value: 23,
        min: 18,
        max: 30,
        step: 1,
        unit: 'C',
        ...blocked,
      },
      {
        id: 'fan',
        kind: 'choice',
        place: 'air',
        label: 'Vento',
        value: 'high',
        options: [
          { id: 'low', label: '1' },
          { id: 'high', label: '2' },
        ],
        ...blocked,
      },
      {
        id: 'swirl',
        kind: 'switch',
        place: 'air',
        label: 'Vento em Volta',
        value: false,
        ...blocked,
      },
      {
        id: 'energySaving',
        kind: 'switch',
        place: 'comfort',
        label: 'Eco',
        value: true,
        ...blocked,
      },
      {
        id: 'offTimer',
        kind: 'timer',
        place: 'time',
        label: 'Off timer',
        value: null,
        max: 1440,
        ...blocked,
      },
      { id: 'filterLeft', kind: 'info', place: 'info', label: 'Filtro', value: 67, unit: '%' },
      { id: 'fault', kind: 'info', place: 'info', label: 'Defeito', value: false },
    ],
  });
}

/** A unit with every function that has a quick key, and the three things of the quiet line. */
export function allQuick(power = true): ClimateUnit {
  const blocked = power ? {} : { blocked: 'Ligue o ar' };
  const swing = { kind: 'switch', place: 'air', label: 'x', ...blocked } as const;
  const comfort = { ...swing, place: 'comfort' };
  const timer = { kind: 'timer', place: 'time', label: 'x', max: 420, ...blocked } as const;
  const info = { kind: 'info', place: 'info', unit: '%' } as const;
  return makeUnit('Estudo', {
    state: { power, current: 25 },
    controls: [
      { ...POWER, value: power },
      { ...swing, id: 'swingVertical', value: true },
      { ...swing, id: 'swingHorizontal', value: false },
      { ...comfort, id: 'energySaving', value: false },
      { ...comfort, id: 'displayLight', value: true },
      { ...timer, id: 'onTimer', value: null },
      { ...timer, id: 'offTimer', value: null },
      { ...timer, id: 'sleep', value: 60 },
      { ...info, id: 'filterLeft', label: 'Filtro', value: 67 },
      { ...info, id: 'humidity', label: 'Umidade', value: 48 },
    ],
  });
}

/** The unit with one more control. */
export function withControl(unit: ClimateUnit, control: ClimateControl): ClimateUnit {
  return { ...unit, controls: [...(unit.controls ?? []), control] };
}
