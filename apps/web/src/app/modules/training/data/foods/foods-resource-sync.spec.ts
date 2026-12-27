import { TestBed } from '@angular/core/testing';
import { TRAINING_RESOURCE_SYNCS, type ResourceSync } from '../sync/resource-sync';
import type { FoodDto } from './food';
import { foodDto, setupFoods } from './food-data-test-kit';

function setup() {
  const t = setupFoods();
  const sync = TestBed.inject(TRAINING_RESOURCE_SYNCS).find(
    (resource) => resource.resource === 'foods',
  ) as ResourceSync<FoodDto>;
  return { ...t, sync };
}

describe('foods resource sync', () => {
  it('stores a pulled page, keeping tombstones, without queuing a write back', async () => {
    const t = setup();

    await t.sync.merge([foodDto('kept'), foodDto('gone', { deleted: true })]);

    expect(await t.trainingDb.foods.get('kept')).toMatchObject({
      kcalPer100g: 60,
      deletedAt: null,
    });
    expect((await t.trainingDb.foods.get('gone'))?.deletedAt).not.toBeNull();
    expect(await t.outbox()).toEqual([]);
  });

  it('refuses a page with an unsupported source and stores none of it', async () => {
    const t = setup();

    await expect(
      (async () => t.sync.merge([foodDto('known'), foodDto('odd', { source: 'vendor' })]))(),
    ).rejects.toThrow('Unsupported food source: vendor');
    expect(await t.trainingDb.foods.count()).toBe(0);
  });

  it('rejects when the page cannot be written, so the pull does not count it as merged', async () => {
    const t = setup();
    vi.spyOn(t.trainingDb.foods, 'bulkPut').mockRejectedValue(new Error('disk full'));

    await expect(t.sync.merge([foodDto('lost')])).rejects.toThrow('disk full');
    expect(await t.trainingDb.foods.count()).toBe(0);
  });
});
