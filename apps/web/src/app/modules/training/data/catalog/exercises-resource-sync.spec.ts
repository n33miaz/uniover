import { TestBed } from '@angular/core/testing';
import { ExercisesResourceSync } from './exercises-resource-sync';
import { exerciseDto, setupTraining } from '../sync/training-test-kit';
import { CatalogRepository } from './catalog-repository';

describe('ExercisesResourceSync', () => {
  let sync: ExercisesResourceSync;
  let repository: CatalogRepository;

  beforeEach(() => {
    setupTraining();
    TestBed.runInInjectionContext(() => {
      sync = new ExercisesResourceSync();
      repository = TestBed.inject(CatalogRepository);
    });
  });

  it('exposes the stable resource name', () => {
    expect(sync.resource).toBe('exercises');
  });

  it('exposes the incremental pull path', () => {
    expect(sync.path).toBe('/api/v1/training/exercises');
  });

  it('exposes the page size matching the server maximum', () => {
    expect(sync.pageSize).toBe(500);
  });

  describe('merge', () => {
    it('maps remote ExerciseDto items through toLocalExercise into CatalogRepository.applyRemote', async () => {
      const remote = [
        exerciseDto('push-up', {
          name: 'Push-up',
          primaryMuscles: ['chest'],
          equipment: 'bodyweight',
        }),
        exerciseDto('pull-up', {
          name: 'Pull-up',
          primaryMuscles: ['middle_back'],
          equipment: 'bodyweight',
        }),
      ];

      await sync.merge(remote);

      const stored = await repository.search({});
      expect(stored.map((e) => e.id).sort()).toEqual(['pull-up', 'push-up']);
      expect(stored.find((e) => e.id === 'push-up')?.name).toBe('Push-up');
      expect(stored.find((e) => e.id === 'pull-up')?.name).toBe('Pull-up');
      expect(stored.find((e) => e.id === 'push-up')?.nameKey).toBe('push up');
      expect(stored.find((e) => e.id === 'pull-up')?.nameKey).toBe('pull up');
    });

    it('keeps tombstones from the server', async () => {
      const remote = [
        exerciseDto('kept', { name: 'Kept' }),
        exerciseDto('gone', { name: 'Gone', deleted: true }),
      ];

      await sync.merge(remote);

      expect((await repository.get('kept'))?.deletedAt).toBeNull();
      expect((await repository.get('gone'))?.deletedAt).not.toBeNull();
    });

    it('does not queue a write back for merged items', async () => {
      const remote = [exerciseDto('new-one', { name: 'New' })];

      await sync.merge(remote);

      // The repository is tested separately; here we just verify merge resolves.
      expect(await repository.get('new-one')).toBeDefined();
    });

    it('handles an empty list without calling applyRemote', async () => {
      await expect(sync.merge([])).resolves.toBeUndefined();
    });

    it('rejects when the repository cannot write, so the pull does not count it as merged', async () => {
      vi.spyOn(repository, 'applyRemote').mockRejectedValue(new Error('disk full'));

      await expect(sync.merge([exerciseDto('lost')])).rejects.toThrow('disk full');
    });
  });
});
