import { TestBed } from '@angular/core/testing';
import { TRAINING_RESOURCE_SYNCS, type ResourceSync } from '../sync/resource-sync';
import type { GoalDto } from './goal';
import { goalDto, setupGoals } from './goal-data-test-kit';

function setup() {
  const t = setupGoals();
  const sync = TestBed.inject(TRAINING_RESOURCE_SYNCS).find(
    (resource) => resource.resource === 'goals',
  ) as ResourceSync<GoalDto>;
  return { ...t, sync };
}

// The successful merge, unknown kinds and tombstones are covered by goals-sync.spec.ts.
describe('goals resource sync', () => {
  it('rejects when the page cannot be written, so the pull does not count it as merged', async () => {
    const t = setup();
    vi.spyOn(t.trainingDb.goals, 'bulkPut').mockRejectedValue(new Error('disk full'));

    await expect(t.sync.merge([goalDto('weekly_sessions')])).rejects.toThrow('disk full');
    expect(await t.trainingDb.goals.count()).toBe(0);
  });
});
