import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { LocalMealEntry } from '../data/meals/meal';
import { localMeal } from '../data/meals/meal-data-test-kit';
import type { MealRepository } from '../data/meals/meal-repository';
import { DiaryDay } from './diary-day';

describe('DiaryDay', () => {
  const lunch = localMeal('meal-lunch', { kcal: 200 });
  let today: WritableSignal<string>;
  let revision: WritableSignal<number>;
  let entriesOf: ReturnType<typeof vi.fn<(day: string) => Promise<LocalMealEntry[]>>>;

  beforeEach(() => {
    today = signal('2026-10-23');
    revision = signal(0);
    entriesOf = vi.fn(async () => []);
  });

  const settle = async () => {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve));
  };

  async function open(): Promise<DiaryDay> {
    const meals = { revision, entriesOf } as unknown as MealRepository;
    const diary = TestBed.runInInjectionContext(() => new DiaryDay(meals, today, () => false));
    await settle();
    return diary;
  }

  /** The next read stays open until the test ends it. */
  function hold() {
    let finish!: (entries: LocalMealEntry[]) => void;
    let fail!: (reason: Error) => void;
    entriesOf.mockReturnValueOnce(
      new Promise((resolve, reject) => {
        finish = resolve;
        fail = reject;
      }),
    );
    return { finish, fail };
  }

  it.each([
    ['an empty day', '', '2026-10-23'],
    ['tomorrow', '2026-10-24', '2026-10-23'],
    ['a later year', '2027-01-01', '2026-10-23'],
    ['today', '2026-10-23', '2026-10-23'],
    ['yesterday', '2026-10-22', '2026-10-22'],
  ])('chooses %s without passing today', async (_, requested, expected) => {
    const diary = await open();

    diary.choose(requested);

    expect(diary.day()).toBe(expected);
  });

  it.each([
    ['back over a month', '2026-10-01', -1, '2026-09-30'],
    ['back over a year', '2026-01-01', -1, '2025-12-31'],
    ['forward over a year', '2025-12-31', 1, '2026-01-01'],
    ['back to a leap day', '2024-03-01', -1, '2024-02-29'],
    ['back in a common year', '2026-03-01', -1, '2026-02-28'],
    ['up to today', '2026-10-22', 1, '2026-10-23'],
  ])('moves %s', async (_, from, offset, expected) => {
    const diary = await open();
    diary.choose(from);

    expect(diary.move(offset)).toBe(true);
    expect(diary.day()).toBe(expected);
  });

  it('stays on today however many times it is asked to go further', async () => {
    const diary = await open();

    expect(diary.move(1)).toBe(false);
    expect(diary.move(1)).toBe(false);
    await settle();

    expect(diary.day()).toBe('2026-10-23');
    expect(entriesOf).toHaveBeenCalledTimes(1);
  });

  it('has no entries and no energy on an empty day', async () => {
    const diary = await open();

    expect(diary.loaded()).toBe(true);
    expect(diary.loadError()).toBe('');
    expect(diary.entries()).toEqual([]);
    expect(diary.entriesOf('lunch')).toEqual([]);
    expect(diary.kcalOf('lunch')).toBe(0);
  });

  it('keeps each meal to its own entries and energy', async () => {
    const dinner = localMeal('meal-dinner', { mealType: 'dinner', kcal: 300 });
    entriesOf.mockResolvedValue([lunch, dinner]);
    const diary = await open();

    expect(diary.entriesOf('dinner')).toEqual([dinner]);
    expect(diary.kcalOf('lunch')).toBe(200);
    expect(diary.kcalOf('breakfast')).toBe(0);
  });

  it('drops the entries when the read fails, and recovers on the next one', async () => {
    entriesOf.mockResolvedValue([lunch]);
    const diary = await open();
    entriesOf.mockRejectedValueOnce(new Error('database unavailable'));

    await diary.load();

    expect(diary.entries()).toEqual([]);
    expect(diary.loaded()).toBe(true);
    expect(diary.loadError()).toContain('Não foi possível ler os lançamentos');

    // Nothing is on screen after a failure, so reading again is a wait.
    const again = hold();
    const reading = diary.load();
    expect(diary.loadError()).toBe('');
    expect(diary.loaded()).toBe(false);
    again.finish([lunch]);
    await reading;
    expect(diary.entries()).toEqual([lunch]);
    expect(diary.loaded()).toBe(true);
  });

  it('reads again when a meal is saved', async () => {
    const diary = await open();
    entriesOf.mockResolvedValue([lunch]);

    revision.set(1);
    await settle();

    expect(diary.entries()).toEqual([lunch]);
    expect(entriesOf).toHaveBeenCalledTimes(2);
  });

  it.each(['answers', 'fails'])(
    'ignores an older read of the same day that %s late',
    async (ending) => {
      const diary = await open();
      const old = hold();
      const reading = diary.load();
      entriesOf.mockResolvedValueOnce([lunch]);
      await diary.load();

      if (ending === 'answers') old.finish([]);
      else old.fail(new Error('too late'));
      await reading;

      expect(diary.entries()).toEqual([lunch]);
      expect(diary.loadError()).toBe('');
      expect(diary.loaded()).toBe(true);
    },
  );

  it('waits for the new day, and ignores what arrives for the one left behind', async () => {
    const diary = await open();
    const left = hold();
    const reading = diary.load();
    const next = hold();
    diary.choose('2026-10-22');
    TestBed.tick();

    left.finish([lunch]);
    await reading;
    expect(diary.entries()).toEqual([]);
    expect(diary.loaded()).toBe(false);

    next.finish([]);
    await settle();
    expect(diary.loaded()).toBe(true);
    expect(entriesOf).toHaveBeenLastCalledWith('2026-10-22');
  });
});
