import { Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { createTrainingTestDb } from '../sync/training-test-kit';
import { exclusiveLocks, grantEverything, installLocks, removeLocks } from '../tab-lock-test-kit';
import { TRAINING_DB, TrainingDb } from '../training-db';
import {
  RoutineRepository,
  type RoutineDraftItem,
  type RoutineWriteResult,
} from './routine-repository';
import { toLocalRoutine } from './routine';
import { routineDto, seedCatalog, setupRoutines, TEMPLATES_DTO } from './routine-data-test-kit';

const quota = () => Object.assign(new Error('cheio'), { name: 'QuotaExceededError' });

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

function savedRoutine(result: RoutineWriteResult) {
  if (result.status !== 'saved') throw new Error(`esperava "saved", veio "${result.status}"`);
  return result.routine;
}

/** Deixa a primeira entrada na fila passar e faz a segunda falhar (por falta de espaço, se o teste não disser outra coisa). */
function failSecondEnqueue(t: ReturnType<typeof setupRoutines>, error: Error = quota()) {
  const original = t.db.outbox.add.bind(t.db.outbox) as (...args: unknown[]) => Promise<unknown>;
  let calls = 0;
  vi.spyOn(t.db.outbox, 'add').mockImplementation(((...args: unknown[]) => {
    calls++;
    return calls === 2 ? Promise.reject(error) : original(...args);
  }) as never);
}

describe('RoutineRepository', () => {
  describe('selectProgram', () => {
    const SLUGS = ['supino', 'crucifixo', 'rosca', 'triceps'];

    /** O modelo "duplo" com os dias da semana (segunda e quarta) e um segundo modelo, para trocar de programa. */
    function withPrograms(t: ReturnType<typeof setupRoutines>) {
      const [duplo] = TEMPLATES_DTO.items;
      t.api.dto = {
        items: [
          {
            ...duplo,
            routines: duplo.routines.map((day, index) => ({
              ...day,
              weekdays: [index === 0 ? 1 : 3],
            })),
          },
          {
            ...duplo,
            id: 'outro',
            name: 'Outro',
            routines: duplo.routines
              .slice(0, 1)
              .map((day) => ({ ...day, name: 'Terça · X', weekdays: [2] })),
          },
        ],
      };
    }

    it('saves the routines (active, with program and weekdays), the choice, and queues them: routines first, then the program', async () => {
      const t = setupRoutines();
      withPrograms(t);
      await seedCatalog(t.trainingDb, SLUGS);

      const result = await t.repository.selectProgram('duplo');

      if (result.status !== 'saved') throw new Error(result.status);
      expect(result.routines.map((row) => [row.programId, row.weekdays, row.active])).toEqual([
        ['duplo', [1], true],
        ['duplo', [3], true],
      ]);
      expect(await t.repository.activeProgramId()).toBe('duplo');
      const queued = await t.outbox();
      expect(queued.map((entry) => entry.method)).toEqual(['PUT', 'PUT', 'PUT']);
      expect(
        queued.map((entry) =>
          entry.url.replace(/.*\/training\//, '').replace(/[0-9a-f-]{36}/, ':id'),
        ),
      ).toEqual(['routines/:id', 'routines/:id', 'program']);
      expect(queued[0].body).toMatchObject({ programId: 'duplo', weekdays: [1], active: true });
      expect(queued[2].body).toMatchObject({ programId: 'duplo' });
    });

    it('works with no network at all, from the cached templates, and everything waits in the queue', async () => {
      const t = setupRoutines();
      withPrograms(t);
      await seedCatalog(t.trainingDb, SLUGS);
      await t.repository.templates();
      t.api.failing = true;

      const result = await t.repository.selectProgram('duplo');

      expect(result.status).toBe('saved');
      expect(await t.repository.activeProgramId()).toBe('duplo');
      expect(await t.outbox()).toHaveLength(3);
    });

    it('says the templates are unavailable when neither the network nor the cache has them', async () => {
      const t = setupRoutines();
      t.api.failing = true;

      expect((await t.repository.selectProgram('duplo')).status).toBe('templates-unavailable');
      expect(await t.repository.activeProgramId()).toBeNull();
      expect(await t.outbox()).toEqual([]);
    });

    it('never makes the rejected historical template a program', async () => {
      const t = setupRoutines();
      await seedCatalog(t.trainingDb, SLUGS);

      expect(await t.repository.selectProgram('historical-ab')).toEqual({
        status: 'template-not-found',
      });
    });

    it('switching deactivates the previous program (kept), and choosing it again reactivates without duplicating', async () => {
      const t = setupRoutines();
      withPrograms(t);
      await seedCatalog(t.trainingDb, SLUGS);
      await t.repository.selectProgram('duplo');

      await t.repository.selectProgram('outro');
      const afterSwitch = await t.repository.listAll();
      expect(afterSwitch.map((row) => [row.programId, row.active])).toEqual([
        ['duplo', false],
        ['duplo', false],
        ['outro', true],
      ]);
      expect(await t.repository.activeProgramId()).toBe('outro');

      await t.repository.selectProgram('duplo');
      const afterBack = await t.repository.listAll();
      expect(afterBack).toHaveLength(3);
      expect(afterBack.map((row) => [row.programId, row.active])).toEqual([
        ['duplo', true],
        ['duplo', true],
        ['outro', false],
      ]);
      expect(await t.repository.activeProgramId()).toBe('duplo');
    });

    it('recreates the routines of the program when they were all deleted', async () => {
      const t = setupRoutines();
      withPrograms(t);
      await seedCatalog(t.trainingDb, SLUGS);
      const first = await t.repository.selectProgram('duplo');
      if (first.status !== 'saved') throw new Error(first.status);
      for (const row of first.routines) await t.repository.softDelete(row.id);

      const again = await t.repository.selectProgram('duplo');

      if (again.status !== 'saved') throw new Error(again.status);
      expect(again.routines).toHaveLength(2);
      expect((await t.repository.list()).map((row) => row.programId)).toEqual(['duplo', 'duplo']);
    });

    it('leaves nothing behind when the queue is full', async () => {
      const t = setupRoutines();
      withPrograms(t);
      await seedCatalog(t.trainingDb, SLUGS);
      failSecondEnqueue(t);

      expect(await t.repository.selectProgram('duplo')).toEqual({ status: 'storage-full' });

      expect(await t.trainingDb.routines.count()).toBe(0);
      expect(await t.repository.activeProgramId()).toBeNull();
      expect(await t.outbox()).toEqual([]);
    });

    it('editing a program routine keeps its program and weekdays', async () => {
      const t = setupRoutines();
      withPrograms(t);
      await seedCatalog(t.trainingDb, SLUGS);
      const result = await t.repository.selectProgram('duplo');
      if (result.status !== 'saved') throw new Error(result.status);
      const [first] = result.routines;

      const saved = savedRoutine(
        await t.repository.save({
          id: first.id,
          name: 'Segunda · Nova',
          items: [draftItem('supino')],
        }),
      );

      expect([saved.programId, saved.weekdays]).toEqual(['duplo', [1]]);
      expect((await t.repository.get(first.id))?.programId).toBe('duplo');
    });

    it('takes the choice made on another device when it is newer, and keeps its own when it is older', async () => {
      const t = setupRoutines();
      await t.repository.applyRemoteProgram([
        { id: 'active', programId: 'duplo', updatedAt: 10, clientUpdatedAt: 100 },
      ]);
      expect(await t.repository.activeProgramId()).toBe('duplo');

      await t.repository.applyRemoteProgram([
        { id: 'active', programId: 'outro', updatedAt: 20, clientUpdatedAt: 50 },
      ]);
      expect(await t.repository.activeProgramId()).toBe('duplo');

      await t.repository.applyRemoteProgram([
        { id: 'active', programId: 'outro', updatedAt: 30, clientUpdatedAt: 200 },
      ]);
      expect(await t.repository.activeProgramId()).toBe('outro');
    });

    describe('in two tabs at the same time', () => {
      afterEach(removeLocks);

      /** Uma segunda aba: outra conexão ao MESMO banco do aparelho e outro repositório (a fila e os modelos são os mesmos). */
      function openOtherTab(factory: IDBFactory, db: TrainingDb) {
        const otherDb = new TrainingDb(db.name, {
          indexedDB: factory,
          IDBKeyRange: FakeIDBKeyRange,
        });
        const injector = Injector.create({
          providers: [{ provide: TRAINING_DB, useValue: otherDb }],
          parent: TestBed.inject(Injector),
        });
        return {
          repository: runInInjectionContext(injector, () => new RoutineRepository()),
          db: otherDb,
        };
      }

      async function chooseInBothTabs() {
        const factory = new FakeIDBFactory();
        const t = setupRoutines(createTrainingTestDb(factory));
        withPrograms(t);
        await seedCatalog(t.trainingDb, SLUGS);
        const other = openOtherTab(factory, t.trainingDb);
        try {
          await Promise.all([
            t.repository.selectProgram('duplo'),
            other.repository.selectProgram('duplo'),
          ]);
          const alive = (await t.trainingDb.routines.toArray())
            .filter((row) => row.deletedAt === null && row.programId === 'duplo')
            .sort((a, b) => a.position - b.position);
          return {
            t,
            alive,
            program: await t.repository.activeProgramId(),
            routinePuts: (await t.outbox()).filter((entry) => entry.url.includes('/routines/')),
          };
        } finally {
          other.db.close();
        }
      }

      function expectRoutinesCreatedOnce(done: Awaited<ReturnType<typeof chooseInBothTabs>>) {
        expect(done.alive.map((row) => row.weekdays)).toEqual([[1], [3]]);
        expect(done.alive.every((row) => row.active)).toBe(true);
        expect(done.program).toBe('duplo');
        // Uma ficha, um PUT: a aba que chegou depois não grava as fichas do modelo de novo.
        expect(done.routinePuts).toHaveLength(2);
      }

      it('creates the routines of the program once', async () => {
        expectRoutinesCreatedOnce(await chooseInBothTabs());
      });

      it('serializes the two choices through an exclusive lock named after the account database', async () => {
        const locks = exclusiveLocks();
        installLocks(locks.manager);

        const done = await chooseInBothTabs();

        expectRoutinesCreatedOnce(done);
        expect(locks.requested).toEqual([
          `uniover-training-program:${done.t.trainingDb.name}`,
          `uniover-training-program:${done.t.trainingDb.name}`,
        ]);
      });

      it('still creates them once when the lock lets both tabs in: the check is inside the write', async () => {
        installLocks(grantEverything());

        expectRoutinesCreatedOnce(await chooseInBothTabs());
      });

      it('does not duplicate the routines when a pull brings them while the choice is being built', async () => {
        const t = setupRoutines();
        withPrograms(t);
        await seedCatalog(t.trainingDb, SLUGS);
        const repository = t.repository as unknown as {
          buildRoutines: (...args: unknown[]) => Promise<unknown>;
        };
        const build = repository.buildRoutines.bind(repository);
        vi.spyOn(repository, 'buildRoutines').mockImplementationOnce(async (...args) => {
          const built = await build(...args);
          // Outro aparelho já tinha escolhido este programa: o puxar traz as fichas dele no meio da decisão.
          await t.repository.applyRemote([
            toLocalRoutine(routineDto('remota-a', { programId: 'duplo', weekdays: [1] })),
            toLocalRoutine(routineDto('remota-b', { programId: 'duplo', weekdays: [3] })),
          ]);
          return built;
        });

        const result = await t.repository.selectProgram('duplo');

        if (result.status !== 'saved') throw new Error(result.status);
        expect(result.routines.map((row) => row.id).sort()).toEqual(['remota-a', 'remota-b']);
        expect(
          (await t.repository.listAll()).filter((row) => row.programId === 'duplo'),
        ).toHaveLength(2);
        expect(await t.repository.activeProgramId()).toBe('duplo');
        expect((await t.outbox()).map((entry) => entry.url.replace(/.*\/training\//, ''))).toEqual([
          'program',
        ]);
      });
    });
  });
});
