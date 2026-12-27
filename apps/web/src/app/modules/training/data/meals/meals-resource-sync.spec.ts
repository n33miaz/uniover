import { TestBed } from '@angular/core/testing';
import { TRAINING_RESOURCE_SYNCS, type ResourceSync } from '../sync/resource-sync';
import type { MealDto } from './meal';
import { mealDto, setupMeals } from './meal-data-test-kit';

function setup() {
  const t = setupMeals();
  const sync = TestBed.inject(TRAINING_RESOURCE_SYNCS).find(
    (resource) => resource.resource === 'meals',
  ) as ResourceSync<MealDto>;
  return { ...t, sync };
}

describe('meals resource sync', () => {
  it('stores a pulled page, keeping tombstones, without queuing a write back', async () => {
    const t = setup();

    await t.sync.merge([mealDto('kept'), mealDto('gone', { deleted: true })]);

    expect(await t.trainingDb.meals.get('kept')).toMatchObject({
      quantityGrams: 100,
      deletedAt: null,
    });
    expect((await t.trainingDb.meals.get('gone'))?.deletedAt).not.toBeNull();
    expect(await t.outbox()).toEqual([]);
  });

  it('skips a meal type this version does not know and stores the rest of the page', async () => {
    const t = setup();

    await t.sync.merge([mealDto('unknown', { mealType: 'brunch' }), mealDto('known')]);

    expect((await t.trainingDb.meals.toArray()).map((row) => row.id)).toEqual(['known']);
  });

  it('rejects when the page cannot be written, so the pull does not count it as merged', async () => {
    const t = setup();
    vi.spyOn(t.trainingDb.meals, 'bulkPut').mockRejectedValue(new Error('disk full'));

    await expect(t.sync.merge([mealDto('lost')])).rejects.toThrow('disk full');
    expect(await t.trainingDb.meals.count()).toBe(0);
  });
});
