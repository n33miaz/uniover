import { localSet } from '../data/progress/progress-data-test-kit';
import type { LocalSet } from '../data/sessions/session';
import { localExercise } from '../data/sync/training-test-kit';
import { item } from '../domain/routines/routine-test-kit';
import type { LiveEntry } from './live-plan';
import { recommendExercise } from './recommend-exercise';

const exercise = (id: string, primaryMuscles: string[], secondaryMuscles: string[] = []) =>
  localExercise(id, { primaryMuscles, secondaryMuscles });

const exercises = new Map(
  [
    exercise('bench', ['chest']),
    exercise('squat', ['quadriceps']),
    exercise('pushdown', ['triceps']),
    exercise('row', ['back'], ['chest']),
    exercise('dip', ['chest'], ['chest']),
    exercise('kickback', [], ['triceps']),
    exercise('pullover', ['triceps'], ['chest', 'chest']),
    exercise('fly', ['chest', 'chest']),
    exercise('deadlift', ['back']),
    exercise('compound', ['back', 'chest']),
    exercise('stretch', []),
  ].map((each) => [each.id, each]),
);

const entry = (exerciseId: string, overrides: Partial<LiveEntry> = {}): LiveEntry => ({
  key: exerciseId,
  itemId: exerciseId,
  planExerciseId: exerciseId,
  exerciseId,
  doneSets: 0,
  targetSets: 1,
  skipped: false,
  extra: false,
  swapped: false,
  ...overrides,
});

const sets = (exerciseId: string, count = 1, overrides: Partial<LocalSet> = {}): LocalSet[] =>
  Array.from({ length: count }, (_, index) =>
    localSet(`${exerciseId}-${index}`, 'session', { exerciseId, ...overrides }),
  );

function recommend(
  entries: readonly LiveEntry[],
  done: readonly LocalSet[] = [],
  secondsLeft = 3600,
): string | null {
  const items = entries
    .filter((each) => each.key !== 'unlisted')
    .map((each, position) => item(each.itemId ?? each.key, position, { restSeconds: 600 }));
  return recommendExercise(entries, items, exercises, done, secondsLeft);
}

describe('recommendExercise', () => {
  it.each<[string, LiveEntry]>([
    ['is outside the routine', entry('bench', { itemId: null, extra: true })],
    ['was skipped', entry('bench', { skipped: true })],
    ['was finished', entry('bench', { finished: true })],
    ['has no set target', entry('bench', { targetSets: null })],
    ['has all its sets done', entry('bench', { doneSets: 1 })],
    ['has more sets than the target', entry('bench', { doneSets: 2 })],
    ['has no routine item', entry('bench', { key: 'unlisted', itemId: 'unlisted' })],
    ['is not in the catalog', entry('missing')],
    ['has no primary muscle', entry('stretch')],
  ])('passes over an exercise that %s', (_, ineligible) => {
    expect(recommend([ineligible, entry('squat')])).toBe('squat');
  });

  it('keeps the plan order between equally worked exercises', () => {
    expect(recommend([entry('bench'), entry('squat')])).toBe('bench');
  });

  it('does not count warmup sets or sets of unknown exercises', () => {
    const done = [
      ...sets('bench'),
      ...sets('squat', 3, { setType: 'warmup' }),
      ...sets('missing', 3),
    ];

    expect(recommend([entry('bench'), entry('squat')], done)).toBe('squat');
  });

  it('counts a secondary muscle as half a set', () => {
    const done = [...sets('row'), ...sets('pushdown')];

    expect(recommend([entry('pushdown'), entry('bench')], done)).toBe('bench');
  });

  it('counts a muscle listed as primary and secondary only once', () => {
    // chest: 2 sets; triceps: 5 secondary halves = 2.5.
    const done = [...sets('dip', 2), ...sets('kickback', 5)];

    expect(recommend([entry('pushdown'), entry('bench')], done)).toBe('bench');
  });

  it('counts a repeated secondary muscle only once', () => {
    const done = sets('pullover');

    expect(recommend([entry('pushdown'), entry('bench')], done)).toBe('bench');
  });

  it('counts a repeated primary muscle only once among the unworked ones', () => {
    expect(recommend([entry('deadlift'), entry('fly')])).toBe('deadlift');
  });

  it('counts a repeated primary muscle only once in the sets done', () => {
    const done = [...sets('fly'), ...sets('pushdown')];

    expect(recommend([entry('pushdown'), entry('bench')], done)).toBe('pushdown');
  });

  it('prefers an unworked muscle over a lower average', () => {
    const done = [...sets('bench', 4), ...sets('pushdown')];

    expect(recommend([entry('pushdown'), entry('compound')], done)).toBe('compound');
  });

  it('compares the average of the primary muscles, not their sum', () => {
    const done = [...sets('bench', 3), ...sets('deadlift'), ...sets('pushdown', 3)];

    expect(recommend([entry('pushdown'), entry('compound')], done)).toBe('compound');
  });

  it('leaves out the rest when only one set is left of a longer target', () => {
    expect(recommend([entry('bench', { targetSets: 3, doneSets: 2 })], [], 45)).toBe('bench');
  });

  it('estimates the set from the last duration logged for the exercise', () => {
    const slow = sets('bench', 1, { durationS: 90 });
    const fast = sets('bench', 1, { durationS: 30 });

    expect(recommend([entry('bench')], slow, 89)).toBeNull();
    expect(recommend([entry('bench')], slow, 90)).toBe('bench');
    expect(recommend([entry('bench')], [...slow, ...fast], 30)).toBe('bench');
  });

  it('falls back to the default duration when the logged one is zero', () => {
    const done = sets('bench', 1, { durationS: 0 });

    expect(recommend([entry('bench')], done, 44)).toBeNull();
    expect(recommend([entry('bench')], done, 45)).toBe('bench');
  });
});
