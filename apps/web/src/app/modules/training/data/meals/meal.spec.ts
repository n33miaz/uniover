import { MEAL_TYPES, resolveMeal, toLocalMeal, toMealBody } from './meal';
import { localMeal, mealDto } from './meal-data-test-kit';

describe('toLocalMeal', () => {
  it('returns null for an unsupported meal type', () => {
    expect(toLocalMeal(mealDto('meal-a', { mealType: 'brunch' }))).toBeNull();
  });

  for (const mealType of MEAL_TYPES) {
    it(`maps a live ${mealType} row`, () => {
      const dto = mealDto('meal-a', {
        mealType,
        eatenAt: '2026-10-01T12:15:00.000Z',
        note: 'sample note',
        updatedAt: '2026-10-01T13:00:00.000Z',
        clientUpdatedAt: '2026-10-01T12:30:00.000Z',
      });

      expect(toLocalMeal(dto)).toEqual({
        id: 'meal-a',
        eatenOn: '2026-10-01',
        eatenAt: Date.UTC(2026, 9, 1, 12, 15),
        mealType,
        foodId: 'food-a',
        name: dto.name,
        quantityGrams: 100,
        kcal: 200,
        proteinG: 10,
        carbG: 20,
        fatG: 5,
        note: 'sample note',
        updatedAt: Date.UTC(2026, 9, 1, 13),
        clientUpdatedAt: Date.UTC(2026, 9, 1, 12, 30),
        deletedAt: null,
      });
    });
  }

  for (const [label, value] of [
    ['null', null],
    ['invalid', 'not-a-number'],
  ] as const) {
    it(`defaults ${label} numeric fields to zero`, () => {
      // The API may send values outside the generated type, so the cast is deliberate.
      const numeric = value as unknown as number;
      const row = toLocalMeal(
        mealDto('meal-a', {
          quantityG: numeric,
          kcal: numeric,
          proteinG: numeric,
          carbG: numeric,
          fatG: numeric,
        }),
      );

      expect(row).toEqual(
        expect.objectContaining({
          quantityGrams: 0,
          kcal: 0,
          proteinG: 0,
          carbG: 0,
          fatG: 0,
        }),
      );
    });
  }

  it('defaults a missing note to an empty string', () => {
    expect(toLocalMeal(mealDto('meal-a', { note: null }))?.note).toBe('');
  });

  it('falls back to updatedAt when clientUpdatedAt is unreadable', () => {
    const row = toLocalMeal(
      mealDto('meal-a', { updatedAt: '2026-10-01T13:00:00.000Z', clientUpdatedAt: '' }),
    );

    expect(row?.clientUpdatedAt).toBe(Date.UTC(2026, 9, 1, 13));
  });

  it('dates the tombstone of a deleted row with updatedAt', () => {
    const row = toLocalMeal(
      mealDto('meal-a', { updatedAt: '2026-10-01T13:00:00.000Z', deleted: true }),
    );

    expect(row?.deletedAt).toBe(Date.UTC(2026, 9, 1, 13));
  });
});

describe('toMealBody', () => {
  it('serializes a live row', () => {
    const row = localMeal('meal-a', { note: 'sample note' });

    expect(toMealBody(row)).toEqual({
      eatenOn: '2026-10-01',
      eatenAt: '2026-10-01T12:00:00.000Z',
      mealType: 'lunch',
      foodId: 'food-a',
      name: row.name,
      quantityG: 100,
      kcal: 200,
      proteinG: 10,
      carbG: 20,
      fatG: 5,
      note: 'sample note',
      clientUpdatedAt: '2026-10-01T12:00:00.000Z',
      deleted: false,
    });
  });

  it('sends null for an absent eating time and an empty note', () => {
    const body = toMealBody({ ...localMeal('meal-a'), eatenAt: null, note: '' });

    expect(body.eatenAt).toBeNull();
    expect(body.note).toBeNull();
  });

  it('marks a tombstone as deleted', () => {
    const body = toMealBody(localMeal('meal-a', { deleted: true }));

    expect(body.deleted).toBe(true);
  });
});

describe('resolveMeal', () => {
  const local = { ...localMeal('meal-a'), clientUpdatedAt: 2_000 };

  it('keeps the local row when it is newer', () => {
    const remote = { ...local, clientUpdatedAt: 1_000 };

    expect(resolveMeal(local, remote)).toBe(local);
  });

  it('takes the remote row when it is newer', () => {
    const remote = { ...local, clientUpdatedAt: 3_000 };

    expect(resolveMeal(local, remote)).toBe(remote);
  });

  it('prefers the remote row on a tie', () => {
    const remote = { ...local };

    expect(resolveMeal(local, remote)).toBe(remote);
  });
});
