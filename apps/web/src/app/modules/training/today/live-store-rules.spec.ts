import type { RoutineItemModel } from '../domain/routines/routine-model';
import type { LiveEntry, LiveFocus } from './live-plan';
import { canSwapEntry, choiceIsOver, closesExercise, isInPlan } from './live-store-rules';

function item(id: string, supersetGroup: number | null = null): RoutineItemModel {
  return {
    id,
    exerciseId: `ex-${id}`,
    position: 0,
    targetSets: 3,
    repMin: 8,
    repMax: 12,
    restSeconds: 90,
    supersetGroup,
    note: '',
  };
}

function entry(itemId: string | null, overrides: Partial<LiveEntry> = {}): LiveEntry {
  return {
    key: `item:${itemId}`,
    itemId,
    planExerciseId: `ex-${itemId}`,
    exerciseId: `ex-${itemId}`,
    doneSets: 0,
    targetSets: 3,
    skipped: false,
    finished: false,
    extra: false,
    swapped: false,
    ...overrides,
  };
}

function focus(overrides: Partial<LiveFocus> = {}): LiveFocus {
  return {
    key: 'item:a',
    itemId: 'a',
    planExerciseId: 'ex-a',
    exerciseId: 'ex-a',
    setNumber: 3,
    targetSets: 3,
    repMin: 8,
    repMax: 12,
    restSeconds: 90,
    rest: true,
    supersetGroup: null,
    extra: false,
    swapped: false,
    position: 1,
    total: 2,
    chosen: false,
    ...overrides,
  };
}

describe('live store rules', () => {
  describe('closesExercise', () => {
    it('closes on the last set of the target, not before', () => {
      expect(closesExercise(focus({ setNumber: 2 }), [], [])).toBe(false);
      expect(closesExercise(focus({ setNumber: 3 }), [], [])).toBe(true);
    });

    it.each([
      ['no focus', null],
      ['an exercise outside the routine', focus({ itemId: null })],
      ['an exercise without a target', focus({ targetSets: null })],
      ['a set beyond the target', focus({ setNumber: 4, extra: true })],
    ])('never closes with %s', (_name, current) => {
      expect(closesExercise(current, [], [])).toBe(false);
    });

    it.each([
      ['is still short of its target', { doneSets: 2 }, false],
      ['reached its target', { doneSets: 3 }, true],
      ['was skipped', { skipped: true }, true],
      ['was finished early', { finished: true }, true],
    ])('in a superset, when the other half %s', (_name, other, closes) => {
      const items = [item('a', 1), item('b', 1), item('c')];
      const entries = [entry('a', { doneSets: 2 }), entry('b', other), entry('c')];

      expect(closesExercise(focus({ supersetGroup: 1 }), entries, items)).toBe(closes);
    });

    it('does not wait for a superset item that has no line in the plan', () => {
      const items = [item('a', 1), item('b', 1)];

      expect(closesExercise(focus({ supersetGroup: 1 }), [entry('a')], items)).toBe(true);
    });
  });

  describe('canSwapEntry', () => {
    it('accepts a routine line with sets left to do', () => {
      expect(canSwapEntry(entry('a', { doneSets: 2 }), [])).toBe(true);
      expect(canSwapEntry(entry('a', { targetSets: null, doneSets: 9 }), [])).toBe(true);
    });

    it.each([
      ['a line that does not exist', undefined],
      ['an exercise outside the routine', entry(null)],
      ['a finished line', entry('a', { finished: true })],
      ['a skipped line', entry('a', { skipped: true })],
      ['a line with the target reached', entry('a', { doneSets: 3 })],
    ])('refuses %s', (_name, line) => {
      expect(canSwapEntry(line, [])).toBe(false);
    });

    it('refuses a substitute that already has a set, and only that one', () => {
      const swapped = entry('a', { exerciseId: 'other', swapped: true });

      expect(canSwapEntry(swapped, [{ exerciseId: 'ex-a' }])).toBe(true);
      expect(canSwapEntry(swapped, [{ exerciseId: 'other' }])).toBe(false);
      expect(canSwapEntry(entry('a'), [{ exerciseId: 'ex-a' }])).toBe(true);
    });
  });

  describe('isInPlan', () => {
    const entries = [entry('a'), entry('b', { exerciseId: 'other', swapped: true })];

    it('finds the planned and the substitute exercise of the other lines', () => {
      expect(isInPlan(entries, 'item:a', 'ex-b')).toBe(true);
      expect(isInPlan(entries, 'item:a', 'other')).toBe(true);
      expect(isInPlan(entries, 'item:a', 'new')).toBe(false);
    });

    it('does not count the line being swapped', () => {
      expect(isInPlan(entries, 'item:a', 'ex-a')).toBe(false);
    });
  });

  describe('choiceIsOver', () => {
    const plan = (line: LiveEntry, current: LiveFocus | null = focus()) => ({
      entries: [line],
      focus: current,
      planDone: false,
    });

    it('keeps the chosen line until its target is reached', () => {
      expect(choiceIsOver(plan(entry('a', { doneSets: 2 })), 'item:a')).toBe(false);
      expect(choiceIsOver(plan(entry('a', { doneSets: 3 })), 'item:a')).toBe(true);
    });

    it('keeps a chosen exercise that has no target or is outside the routine', () => {
      expect(choiceIsOver(plan(entry('a', { targetSets: null })), 'item:a')).toBe(false);
      expect(choiceIsOver(plan(entry(null, { doneSets: 5 })), 'item:null')).toBe(false);
      expect(choiceIsOver(plan(entry('a'), null), 'extra:gone')).toBe(false);
    });

    it('ends after the first set in a superset', () => {
      const current = focus({ supersetGroup: 1 });

      expect(choiceIsOver(plan(entry('a', { doneSets: 1 }), current), 'item:a')).toBe(true);
    });
  });
});
