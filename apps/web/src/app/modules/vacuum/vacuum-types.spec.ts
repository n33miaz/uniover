import type { UniOverVacuumControl } from '../../core/native/native-plugins';
import {
  batteryOf,
  controlOf,
  controlsInMore,
  controlsInSight,
  errorOf,
  named,
  phaseOf,
  stateText,
  valueText,
  withCommand,
  VacuumUnit,
} from './vacuum-types';

function control(id: string, extra: Partial<UniOverVacuumControl> = {}): UniOverVacuumControl {
  return { id, kind: 'info', place: 'main', label: id, ...extra };
}

function unitWith(
  controls: readonly UniOverVacuumControl[] | null,
  failure: string | null = null,
): VacuumUnit {
  return { id: 'unit-1', name: 'Robot', controls, failure };
}

const STATES = [
  { id: 'charging', label: 'Charging' },
  { id: 'cleaning', label: 'Cleaning' },
  { id: 'paused', label: 'Paused' },
  { id: 'returning', label: 'Returning' },
];

describe('vacuum type helpers', () => {
  describe('controlOf', () => {
    it('finds a control by id', () => {
      const battery = control('battery', { value: 50 });
      expect(controlOf(unitWith([control('state'), battery]), 'battery')).toBe(battery);
    });

    it('returns undefined for an unknown id', () => {
      expect(controlOf(unitWith([control('state')]), 'missing')).toBeUndefined();
    });

    it('returns undefined without a unit or without controls', () => {
      expect(controlOf(undefined, 'state')).toBeUndefined();
      expect(controlOf(unitWith(null), 'state')).toBeUndefined();
    });
  });

  describe('withCommand', () => {
    const controls = [
      control('cleaning', { kind: 'switch', value: false }),
      control('dock', { kind: 'action' }),
      control('state', { value: 'charging', options: STATES }),
      control('suction', { kind: 'choice', value: 'low' }),
    ];
    const values = (result: readonly UniOverVacuumControl[]) => result.map(({ value }) => value);

    it('starts cleaning and moves the state along', () => {
      const result = withCommand(controls, { control: 'cleaning', value: true });
      expect(values(result)).toEqual([true, undefined, 'cleaning', 'low']);
    });

    it('pauses when cleaning is turned off', () => {
      const result = withCommand(controls, { control: 'cleaning', value: false });
      expect(values(result)).toEqual([false, undefined, 'paused', 'low']);
    });

    it('stops cleaning and returns when sent to the dock', () => {
      const cleaning = withCommand(controls, { control: 'cleaning', value: true });
      const result = withCommand(cleaning, { control: 'dock' });
      expect(values(result)).toEqual([false, undefined, 'returning', 'low']);
    });

    it('changes only the commanded control for other commands', () => {
      const result = withCommand(controls, { control: 'suction', value: 'high' });
      expect(values(result)).toEqual([false, undefined, 'charging', 'high']);
    });

    it('keeps everything for an unknown control', () => {
      expect(withCommand(controls, { control: 'missing', value: true })).toEqual(controls);
    });

    it('keeps a state the robot does not list', () => {
      const limited = [control('state', { value: 'charging', options: [STATES[0]] })];
      expect(withCommand(limited, { control: 'dock' })).toEqual(limited);
    });

    it('keeps a state without options', () => {
      const bare = [control('state', { value: 'charging' })];
      expect(withCommand(bare, { control: 'dock' })).toEqual(bare);
    });

    it('does not mutate the original controls', () => {
      const before = structuredClone(controls);
      withCommand(controls, { control: 'cleaning', value: true });
      expect(controls).toEqual(before);
    });
  });

  describe('controlsInSight and controlsInMore', () => {
    const unit = unitWith([
      control('suction', { kind: 'choice', place: 'comfort' }),
      control('water', { kind: 'switch', place: 'comfort' }),
      control('volume', { kind: 'choice', place: 'more' }),
      control('locate', { kind: 'action', place: 'unknown-place' }),
      control('area', { kind: 'info', place: 'main' }),
      control('map', { kind: 'unknown-kind', place: 'comfort' }),
      ...['cleaning', 'dock', 'state', 'battery', 'error'].map((id) =>
        control(id, { place: 'comfort' }),
      ),
    ]);
    const ids = (list: readonly UniOverVacuumControl[]) => list.map(({ id }) => id);

    it('keeps comfort controls in sight', () => {
      expect(ids(controlsInSight(unit))).toEqual(['suction', 'water']);
    });

    it('puts every other place in the more sheet', () => {
      expect(ids(controlsInMore(unit))).toEqual(['volume', 'locate', 'area']);
    });

    it.each([undefined, unitWith(null), unitWith([])])('is empty for %o', (empty) => {
      expect(controlsInSight(empty)).toEqual([]);
      expect(controlsInMore(empty)).toEqual([]);
    });
  });

  describe('valueText', () => {
    it('uses the label of the selected option', () => {
      expect(valueText(control('state', { value: 'paused', options: STATES }))).toBe('Paused');
    });

    it('returns dashes for a value outside the options', () => {
      expect(valueText(control('state', { value: 'other', options: STATES }))).toBe('--');
      expect(valueText(control('state', { options: STATES }))).toBe('--');
    });

    it('formats numbers in pt-BR without a unit', () => {
      expect(valueText(control('area', { value: 1234.5 }))).toBe('1.234,5');
    });

    it('joins the percent sign to the number', () => {
      expect(valueText(control('battery', { value: 80, unit: '%' }))).toBe('80%');
    });

    it('separates other units with a space', () => {
      expect(valueText(control('area', { value: 0, unit: 'm²' }))).toBe('0 m²');
    });

    it('translates booleans', () => {
      expect(valueText(control('mop', { value: true }))).toBe('Sim');
      expect(valueText(control('mop', { value: false }))).toBe('Não');
    });

    it('returns text as it is, ignoring an empty option list', () => {
      expect(valueText(control('mode', { value: 'auto', options: [] }))).toBe('auto');
    });

    it('returns dashes without a value', () => {
      expect(valueText(control('mode'))).toBe('--');
      expect(valueText(control('mode', { value: null }))).toBe('--');
    });
  });

  describe('stateText', () => {
    const state = control('state', { value: 'cleaning', options: STATES });

    it('describes the state', () => {
      expect(stateText(unitWith([state]))).toBe('Cleaning');
    });

    it('reports offline over a known state', () => {
      expect(stateText(unitWith([state], 'timeout'))).toBe('Sem conexão');
    });

    it.each([null, [], [control('state')], [control('state', { value: null })]])(
      'reports an unknown state for %o',
      (controls) => {
        expect(stateText(unitWith(controls))).toBe('Estado Não Informado');
      },
    );
  });

  describe('batteryOf', () => {
    it.each([
      [-5, 0],
      [42, 42],
      [130, 100],
    ])('limits %d to %d', (value, expected) => {
      expect(batteryOf(unitWith([control('battery', { value })]))).toBe(expected);
    });

    it('returns null without a numeric level', () => {
      expect(batteryOf(unitWith(null))).toBeNull();
      expect(batteryOf(unitWith([control('battery', { value: '50' })]))).toBeNull();
    });
  });

  describe('errorOf', () => {
    it('describes an error', () => {
      const options = [{ id: 'stuck', label: 'Stuck' }];
      expect(errorOf(unitWith([control('error', { value: 'stuck', options })]))).toBe('Stuck');
    });

    it.each([undefined, null, 'none'])('returns null for the value %s', (value) => {
      expect(errorOf(unitWith([control('error', { value })]))).toBeNull();
    });

    it('returns null without a unit or an error control', () => {
      expect(errorOf(undefined)).toBeNull();
      expect(errorOf(unitWith([]))).toBeNull();
    });
  });

  describe('phaseOf', () => {
    const error = control('error', { value: 'stuck' });

    it('is offline after a failure, even with an error', () => {
      expect(phaseOf(unitWith([error], 'timeout'))).toBe('offline');
      expect(phaseOf(unitWith(null, 'timeout'))).toBe('offline');
    });

    it('is connecting before the first answer', () => {
      expect(phaseOf(unitWith(null))).toBe('connecting');
    });

    it('asks for attention on an error', () => {
      expect(phaseOf(unitWith([error]))).toBe('attention');
    });

    it('is connected otherwise', () => {
      expect(phaseOf(unitWith([control('error', { value: 'none' })]))).toBe('connected');
      expect(phaseOf(unitWith([]))).toBe('connected');
    });
  });

  describe('named', () => {
    it('numbers repeated names and fills in missing ones', () => {
      const refs = [
        { id: '1', name: 'Robot' },
        { id: '2', name: null },
        { id: '3', name: 'Robot' },
        { id: '4' },
        { id: '5', name: '' },
        { id: '6', name: 'Robot' },
      ];

      expect(named(refs, 'Unnamed').map(({ id, name }) => [id, name])).toEqual([
        ['1', 'Robot'],
        ['2', 'Unnamed'],
        ['3', 'Robot (2)'],
        ['4', 'Unnamed'],
        ['5', 'Unnamed'],
        ['6', 'Robot (3)'],
      ]);
    });

    it('returns an empty list for no robots', () => {
      expect(named([], 'Unnamed')).toEqual([]);
    });
  });
});
