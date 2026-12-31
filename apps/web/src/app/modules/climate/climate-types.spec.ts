import { makeUnit, NO_LIMITS } from './climate-test-kit';
import {
  baseTarget,
  controlOf,
  controlsInMore,
  controlsInSight,
  fitsOneLine,
  fitTarget,
  isOn,
  limitsOf,
  nudgedTarget,
  offAt,
  timerAt,
  withChange,
} from './climate-types';
import type { ClimateControl, ClimateLimits } from './climate-types';

const READ_AT = '2026-01-10T12:00:00.000Z';
const READ_MS = Date.parse(READ_AT);
const LIMITS: ClimateLimits = { min: 16, max: 30, step: 1 };

function control(id: string, extra: Partial<ClimateControl> = {}): ClimateControl {
  return { id, kind: 'switch', place: 'main', label: id, value: false, ...extra };
}

const ids = (controls: readonly ClimateControl[]) => controls.map(({ id }) => id);
const options = (...labels: string[]) => labels.map((label, index) => ({ id: `${index}`, label }));

describe('climate types', () => {
  describe('withChange', () => {
    it('puts the change on the state and on the matching control only', () => {
      const unit = makeUnit('a', {
        controls: [control('target', { value: 23 }), control('swing')],
      });

      const changed = withChange(unit, { target: 20 });

      expect(changed.state).toEqual({ ...unit.state, target: 20 });
      expect(changed.controls?.[0]).toEqual(control('target', { value: 20 }));
      expect(changed.controls?.[1]).toBe(unit.controls?.[1]);
    });

    it('applies false and null as chosen values', () => {
      const unit = makeUnit('a', {
        controls: [control('power', { value: true }), control('target', { value: 23 })],
      });

      const changed = withChange(unit, { power: false, target: null as unknown as number });

      expect(changed.state.power).toBe(false);
      expect(changed.state.target).toBeNull();
      expect(changed.controls?.map(({ value }) => value)).toEqual([false, null]);
    });

    it('leaves the given unit untouched', () => {
      const unit = makeUnit('a', { controls: [control('power', { value: true })] });

      withChange(unit, { power: false });

      expect(unit.state.power).toBe(true);
      expect(unit.controls?.[0].value).toBe(true);
    });

    it('keeps controls absent when the unit has none', () => {
      const changed = withChange(makeUnit('a'), { mode: 'heat' });

      expect(changed.state.mode).toBe('heat');
      expect(changed.controls).toBeUndefined();
    });
  });

  describe('isOn', () => {
    it.each([
      [true, true, true],
      [true, false, false],
      [false, true, false],
      [false, false, false],
    ])('with online %s and power %s is %s', (online, power, expected) => {
      expect(isOn(makeUnit('a', { online, state: { power } }))).toBe(expected);
    });
  });

  describe('timerAt', () => {
    const unit = makeUnit('a', { state: { readAt: READ_AT } });

    it('counts the minutes from the time of the reading', () => {
      expect(timerAt(unit, 30, READ_MS)).toEqual(new Date(READ_MS + 30 * 60_000));
    });

    it.each([null, undefined, '30', true])('gives nothing for the value %s', (minutes) => {
      expect(timerAt(unit, minutes, READ_MS)).toBeNull();
    });

    it('gives nothing once the moment has come', () => {
      expect(timerAt(unit, 30, READ_MS + 30 * 60_000)).toBeNull();
      expect(timerAt(unit, 30, READ_MS + 31 * 60_000)).toBeNull();
      expect(timerAt(unit, 0, READ_MS)).toBeNull();
    });

    it('gives nothing when the time of the reading is not a date', () => {
      const broken = makeUnit('a', { state: { readAt: 'unknown' } });

      expect(timerAt(broken, 30, READ_MS)).toBeNull();
    });
  });

  describe('offAt', () => {
    it('follows the off timer of the state', () => {
      const unit = makeUnit('a', { state: { readAt: READ_AT, offInMinutes: 90 } });

      expect(offAt(unit, READ_MS)).toEqual(new Date(READ_MS + 90 * 60_000));
    });

    it('gives nothing without an off timer', () => {
      const unit = makeUnit('a', { state: { readAt: READ_AT, offInMinutes: null } });

      expect(offAt(unit, READ_MS)).toBeNull();
    });
  });

  describe('controlOf', () => {
    const unit = makeUnit('a', { controls: [control('swing')] });

    it('finds a control by its id', () => {
      expect(controlOf(unit, 'swing')).toBe(unit.controls?.[0]);
    });

    it('gives nothing for an unknown id, a unit without controls or no unit', () => {
      expect(controlOf(unit, 'other')).toBeUndefined();
      expect(controlOf(makeUnit('b'), 'swing')).toBeUndefined();
      expect(controlOf(undefined, 'swing')).toBeUndefined();
    });
  });

  describe('controlsInSight', () => {
    it('keeps the known kinds of the main and air places, in order', () => {
      const unit = makeUnit('a', {
        controls: [
          control('a', { kind: 'switch', place: 'air' }),
          control('b', { kind: 'choice', place: 'main' }),
          control('c', { kind: 'range' }),
          control('d', { kind: 'timer' }),
          control('e', { kind: 'info' }),
        ],
      });

      expect(ids(controlsInSight(unit))).toEqual(['a', 'b', 'c', 'd', 'e']);
    });

    it('leaves out what the page already draws, unknown kinds and other places', () => {
      const unit = makeUnit('a', {
        controls: [
          control('power'),
          control('mode'),
          control('target'),
          control('fan'),
          control('future', { kind: 'colour' }),
          control('eco', { place: 'comfort' }),
          control('elsewhere', { place: 'attic' }),
        ],
      });

      expect(controlsInSight(unit)).toEqual([]);
    });

    it('is empty without controls', () => {
      expect(controlsInSight(makeUnit('a'))).toEqual([]);
    });
  });

  describe('controlsInMore', () => {
    it('groups by place in a fixed order, with unknown places last', () => {
      const unit = makeUnit('a', {
        controls: [
          control('attic', { place: 'attic' }),
          control('filter', { place: 'info', kind: 'info' }),
          control('timer', { place: 'time', kind: 'timer' }),
          control('eco', { place: 'comfort' }),
          control('cellar', { place: 'cellar' }),
          control('quiet', { place: 'comfort' }),
        ],
      });

      expect(controlsInMore(unit).map(ids)).toEqual([
        ['eco', 'quiet'],
        ['timer'],
        ['filter'],
        ['attic', 'cellar'],
      ]);
    });

    it('drops empty groups, unknown kinds and what stays in sight', () => {
      const unit = makeUnit('a', {
        controls: [
          control('main'),
          control('air', { place: 'air' }),
          control('future', { place: 'comfort', kind: 'colour' }),
          control('timer', { place: 'time', kind: 'timer' }),
        ],
      });

      expect(controlsInMore(unit).map(ids)).toEqual([['timer']]);
    });

    it('is empty without controls', () => {
      expect(controlsInMore(makeUnit('a'))).toEqual([]);
    });
  });

  describe('fitsOneLine', () => {
    it('fits no options at all', () => {
      expect(fitsOneLine([])).toBe(true);
    });

    it('gives each short option a minimum width', () => {
      expect(fitsOneLine(options('1', '2', '3', '4', '5'))).toBe(true);
      expect(fitsOneLine(options('1', '2', '3', '4', '5', '6'))).toBe(false);
    });

    it('sizes every option by the longest label', () => {
      expect(fitsOneLine(options('a'.repeat(12), 'b'))).toBe(true);
      expect(fitsOneLine(options('a'.repeat(13), 'b'))).toBe(false);
    });
  });

  describe('limitsOf', () => {
    it('gives the three limits of the unit', () => {
      expect(limitsOf(makeUnit('a'))).toEqual(LIMITS);
    });

    it('keeps limits that are zero', () => {
      const unit = makeUnit('a', { can: { min: 0, max: 0, step: 0 } });

      expect(limitsOf(unit)).toEqual({ min: 0, max: 0, step: 0 });
    });

    it.each([{ min: null }, { max: null }, { step: null }, NO_LIMITS])(
      'gives nothing with %o',
      (can) => {
        expect(limitsOf(makeUnit('a', { can }))).toBeNull();
      },
    );
  });

  describe('fitTarget', () => {
    it.each([
      [16, 16],
      [30, 30],
      [10, 16],
      [40, 30],
      [22.4, 22],
      [22.5, 23],
    ])('fits %s to %s', (value, expected) => {
      expect(fitTarget(value, LIMITS)).toBe(expected);
    });

    it('counts the steps from the minimum', () => {
      expect(fitTarget(19, { min: 17, max: 30, step: 5 })).toBe(17);
      expect(fitTarget(20, { min: 17, max: 30, step: 5 })).toBe(22);
    });

    it('rounds away the error of decimal steps', () => {
      expect(fitTarget(20.3, { min: 16, max: 30, step: 0.1 })).toBe(20.3);
      expect(fitTarget(16.3, { min: 16, max: 30, step: 0.5 })).toBe(16.5);
    });

    it('stops at a maximum that is off the step', () => {
      expect(fitTarget(30, { min: 16, max: 30, step: 4 })).toBe(30);
    });

    it.each([0, -1])('only limits and rounds with a step of %s', (step) => {
      expect(fitTarget(20.456, { min: 16, max: 30, step })).toBe(20.46);
      expect(fitTarget(40, { min: 16, max: 30, step })).toBe(30);
    });
  });

  describe('baseTarget', () => {
    it('starts from the target the unit tells, as it is', () => {
      const unit = makeUnit('a', { state: { target: 45, current: 20 } });

      expect(baseTarget(unit, LIMITS)).toBe(45);
    });

    it('starts from the fitted air of the room without a target', () => {
      const unit = makeUnit('a', { state: { target: null, current: 21.6 } });

      expect(baseTarget(unit, LIMITS)).toBe(22);
    });

    it('starts from the minimum without a target or a room reading', () => {
      const unit = makeUnit('a', { state: { target: null, current: null } });

      expect(baseTarget(unit, LIMITS)).toBe(16);
    });
  });

  describe('nudgedTarget', () => {
    const at = (target: number | null) => makeUnit('a', { state: { target, current: null } });

    it('goes one degree up or down', () => {
      expect(nudgedTarget(at(23), LIMITS, 1)).toBe(24);
      expect(nudgedTarget(at(23), LIMITS, -1)).toBe(22);
    });

    it('moves a whole degree when the step is smaller', () => {
      expect(nudgedTarget(at(23), { ...LIMITS, step: 0.5 }, 1)).toBe(24);
    });

    it('moves a whole step when the step is larger', () => {
      expect(nudgedTarget(at(20), { ...LIMITS, step: 2 }, 1)).toBe(22);
    });

    it('stays inside the limits', () => {
      expect(nudgedTarget(at(30), LIMITS, 1)).toBe(30);
      expect(nudgedTarget(at(null), LIMITS, -1)).toBe(16);
    });
  });
});
