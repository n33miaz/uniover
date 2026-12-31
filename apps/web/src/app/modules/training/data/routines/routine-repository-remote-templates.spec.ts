import {
  type RoutineDraft,
  type RoutineDraftItem,
  type RoutineWriteResult,
} from './routine-repository';
import { toLocalRoutine } from './routine';
import { routineDto, seedCatalog, setupRoutines } from './routine-data-test-kit';

const draftItem = (
  exerciseId: string,
  extra: Partial<RoutineDraftItem> = {},
): RoutineDraftItem => ({
  exerciseId,
  targetSets: 4,
  repMin: 6,
  repMax: 10,
  restSeconds: 120,
  ...extra,
});

const DRAFT: RoutineDraft = {
  name: '  A · Peito  ',
  items: [draftItem('supino'), draftItem('crucifixo', { targetSets: 3, note: '  devagar  ' })],
};

function savedRoutine(result: RoutineWriteResult) {
  if (result.status !== 'saved') throw new Error(`esperava "saved", veio "${result.status}"`);
  return result.routine;
}

describe('RoutineRepository', () => {
  describe('templates', () => {
    it('keeps a copy and serves it when the network fails', async () => {
      const t = setupRoutines();
      await seedCatalog(t.trainingDb, ['supino', 'crucifixo', 'rosca', 'triceps']);

      expect((await t.repository.templates()).map((template) => template.id)).toEqual(['duplo']);
      t.api.failing = true;

      expect((await t.repository.templates()).map((template) => template.id)).toEqual(['duplo']);
      const result = await t.repository.createFromTemplate('duplo');
      expect(result.status).toBe('saved');
      expect(t.api.calls).toBe(3);
    });

    it('rejects when there is neither network nor copy, and createFromTemplate says so', async () => {
      const t = setupRoutines();
      t.api.failing = true;

      await expect(t.repository.templates()).rejects.toBeDefined();
      expect(await t.repository.createFromTemplate('duplo')).toEqual({
        status: 'templates-unavailable',
      });
    });
  });

  describe('applyRemote', () => {
    it('a newer remote routine replaces the local one, and an older one does not', async () => {
      const t = setupRoutines();
      const created = savedRoutine(await t.repository.save(DRAFT));
      const newer = toLocalRoutine(
        routineDto(created.id, {
          name: 'Do servidor',
          clientUpdatedAt: new Date(created.clientUpdatedAt + 5000).toISOString(),
        }),
      );

      await t.repository.applyRemote([newer]);
      expect((await t.repository.get(created.id))?.name).toBe('Do servidor');

      const older = toLocalRoutine(
        routineDto(created.id, {
          name: 'Velha',
          clientUpdatedAt: new Date(created.clientUpdatedAt - 5000).toISOString(),
        }),
      );
      await t.repository.applyRemote([older]);
      expect((await t.repository.get(created.id))?.name).toBe('Do servidor');
    });

    it('a remote tombstone newer than the local edit deletes it; an older one does not', async () => {
      const t = setupRoutines();
      const created = savedRoutine(await t.repository.save(DRAFT));

      await t.repository.applyRemote([
        toLocalRoutine(
          routineDto(created.id, {
            deleted: true,
            clientUpdatedAt: new Date(created.clientUpdatedAt - 1).toISOString(),
          }),
        ),
      ]);
      expect(await t.repository.get(created.id)).toBeDefined();

      await t.repository.applyRemote([
        toLocalRoutine(
          routineDto(created.id, {
            deleted: true,
            clientUpdatedAt: new Date(created.clientUpdatedAt + 1).toISOString(),
          }),
        ),
      ]);
      expect(await t.repository.get(created.id)).toBeUndefined();
      expect(await t.trainingDb.routines.count()).toBe(1);
    });

    it('a routine that came from the server shows up, and a local one the server does not know stays', async () => {
      const t = setupRoutines();
      const mine = savedRoutine(await t.repository.save(DRAFT));

      await t.repository.applyRemote([toLocalRoutine(routineDto('remota', { name: 'Remota' }))]);

      expect((await t.repository.listAll()).map((row) => row.id).sort()).toEqual(
        [mine.id, 'remota'].sort(),
      );
    });

    it('does nothing with an empty page', async () => {
      const t = setupRoutines();
      const before = t.repository.revision();

      await t.repository.applyRemote([]);

      expect(t.repository.revision()).toBe(before);
    });
  });
});
