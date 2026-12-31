import { localSet } from '../data/progress/progress-data-test-kit';
import type { LocalSet } from '../data/sessions/session';
import { DEFAULT_DURATION_S, type FocusInfo, setCardDefaults } from './set-card-defaults';

const focus = { exerciseId: 'supino', setNumber: 1, repMin: 8 };
const lifting = { recordType: 'weight_reps' };
const timed = { recordType: 'time' };

const set = (id: string, overrides: Partial<LocalSet> = {}) => localSet(id, 'today', overrides);

function infoWith(sets: readonly LocalSet[] | null, exerciseId = 'supino'): FocusInfo {
  return {
    exerciseId,
    last: sets === null ? null : { sessionId: 'past', finishedAt: 1, sets },
    suggestion: { weightKg: null, repsFrom: 8, repsTo: 12, reason: 'no-history' },
  };
}

const lastTime = infoWith([
  set('p1', { weightKg: 40, reps: 10 }),
  set('p2', { weightKg: 42.5, reps: 8 }),
]);

describe('set card defaults', () => {
  describe('without any earlier set', () => {
    it('leaves the load empty and starts at the bottom of the rep range', () => {
      expect(setCardDefaults(focus, lifting, infoWith(null), [], 0).fields).toEqual({
        weightKg: null,
        reps: 8,
        durationS: null,
        rpe: null,
        warmup: false,
        note: '',
      });
    });

    it('starts at a single rep when the range begins at one', () => {
      const singles = { ...focus, repMin: 1 };

      expect(setCardDefaults(singles, lifting, infoWith(null), [], 0).fields.reps).toBe(1);
    });

    it('starts a timed exercise with the default duration and no reps', () => {
      expect(setCardDefaults(focus, timed, infoWith(null), [], 0).fields).toMatchObject({
        weightKg: null,
        reps: null,
        durationS: DEFAULT_DURATION_S,
      });
    });
  });

  describe('with the last time', () => {
    it('copies the set with the same number', () => {
      const second = { ...focus, setNumber: 2 };

      expect(setCardDefaults(focus, lifting, lastTime, [], 0).fields).toMatchObject({
        weightKg: 40,
        reps: 10,
      });
      expect(setCardDefaults(second, lifting, lastTime, [], 0).fields).toMatchObject({
        weightKg: 42.5,
        reps: 8,
      });
    });

    it('copies the duration of a timed exercise', () => {
      const info = infoWith([set('p1', { weightKg: null, reps: null, durationS: 45 })]);

      expect(setCardDefaults(focus, timed, info, [], 0).fields).toMatchObject({
        reps: null,
        durationS: 45,
      });
    });

    it('ignores what was read for another exercise', () => {
      const other = infoWith([set('p1', { weightKg: 90, reps: 5 })], 'agachamento');
      const defaults = setCardDefaults(focus, lifting, other, [], 0);

      expect(defaults.fields).toMatchObject({ weightKg: null, reps: 8 });
      expect(defaults.fill).toBe('wait|||');
    });
  });

  describe('with sets already done today', () => {
    it('repeats the latest one instead of going back to the last time', () => {
      const done = [set('s1', { weightKg: 45, reps: 9 }), set('s2', { weightKg: 47.5, reps: 7 })];

      expect(
        setCardDefaults({ ...focus, setNumber: 3 }, lifting, lastTime, done, 2).fields,
      ).toMatchObject({ weightKg: 47.5, reps: 7 });
    });

    it('does not copy a warm-up', () => {
      const done = [set('s1', { setType: 'warmup', weightKg: 20, reps: 15 })];

      expect(setCardDefaults(focus, lifting, lastTime, done, 1).fields).toMatchObject({
        weightKg: 40,
        reps: 10,
        warmup: false,
      });
    });

    it('does not carry the effort and the note over', () => {
      const done = [set('s1', { rpe: 9, note: 'pesado' })];

      expect(setCardDefaults(focus, lifting, null, done, 1).fields).toMatchObject({
        rpe: null,
        note: '',
      });
    });
  });

  describe('when the card starts over', () => {
    it('changes the key with the exercise, the set number and the number of saved sets', () => {
      const defaults = setCardDefaults(focus, lifting, null, [], 4);

      expect(defaults).toMatchObject({ key: 'supino#1#4', exerciseId: 'supino', setCount: 4 });
      expect(setCardDefaults({ ...focus, setNumber: 2 }, lifting, null, [], 4).key).toBe(
        'supino#2#4',
      );
      expect(setCardDefaults({ ...focus, exerciseId: 'rosca' }, lifting, null, [], 4).key).toBe(
        'rosca#1#4',
      );
    });

    it('changes only the fill when the history arrives', () => {
      const waiting = setCardDefaults(focus, lifting, null, [], 0);
      const empty = setCardDefaults(focus, lifting, infoWith(null), [], 0);
      const filled = setCardDefaults(focus, lifting, lastTime, [], 0);

      expect([waiting.fill, empty.fill, filled.fill]).toEqual([
        'wait|||',
        'none|||',
        'past|40|10|',
      ]);
      expect(new Set([waiting.key, empty.key, filled.key]).size).toBe(1);
    });

    it('changes only the fill when the copied set is corrected', () => {
      const before = setCardDefaults(focus, lifting, lastTime, [set('s1', { weightKg: 45 })], 1);
      const after = setCardDefaults(focus, lifting, lastTime, [set('s1', { weightKg: 50 })], 1);

      expect(after.key).toBe(before.key);
      expect(after.fill).not.toBe(before.fill);
    });
  });
});
