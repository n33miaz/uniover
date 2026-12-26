import { TestBed } from '@angular/core/testing';
import type { OfflineQueue } from '../../../../core/offline-queue/offline-queue';
import { QUEUE_BOUND_ACCOUNT } from '../../../../core/offline-queue/queue-account';
import { TEST_ACCOUNT } from '../../../../core/offline-queue/queue-test-kit';
import { goalDto, setupGoals } from '../goals/goal-data-test-kit';
import { toLocalGoal } from '../goals/goal';
import { seedExercises, setupSessions } from '../sessions/session-data-test-kit';
import type { TrainingDb } from '../training-db';
import { TrainingSync } from './training-sync';
import { closeBeforeQueue } from './training-test-kit';
import { requeueUnsent } from './unsent-writes';

const quota = () => Object.assign(new Error('cheio'), { name: 'QuotaExceededError' });

const marks = (db: TrainingDb) => db.meta.where('key').startsWith('unsent:').toArray();

describe('unsent writes', () => {
  it('keeps no mark once the queue accepted the write, so the next start sends nothing again', async () => {
    const t = setupGoals();
    await t.repository.set('daily_kcal', 2200);
    expect(await marks(t.trainingDb)).toEqual([]);

    TestBed.resetTestingModule();
    const reopened = setupGoals(t.trainingDb);
    await TestBed.inject(TrainingSync).start();

    expect(await reopened.outbox()).toEqual([]);
  });

  it('marks the write in the account database while the queue has not answered, and drops it on requeue', async () => {
    const t = setupGoals();
    await closeBeforeQueue(t.queue(), () => t.repository.set('daily_kcal', 2200));
    expect(await marks(t.trainingDb)).toHaveLength(1);

    TestBed.resetTestingModule();
    const reopened = setupGoals(t.trainingDb);
    await TestBed.inject(TrainingSync).start();

    expect(await reopened.outbox()).toHaveLength(1);
    expect(await marks(reopened.trainingDb)).toEqual([]);
  });

  it('keeps no mark of a write the queue refused and that was undone', async () => {
    const t = setupGoals();
    vi.spyOn(t.db.outbox, 'add').mockRejectedValue(quota());

    expect(await t.repository.set('daily_kcal', 2200)).toEqual({ status: 'storage-full' });

    expect(await t.repository.get('daily_kcal')).toBeUndefined();
    expect(await marks(t.trainingDb)).toEqual([]);
  });

  it('queues the writes in the order they were made: the workout before its set', async () => {
    const t = setupSessions();
    await seedExercises(t.trainingDb);
    await closeBeforeQueue(t.queue(), () => t.repository.start());
    await closeBeforeQueue(t.queue(), () =>
      t.repository.addSet({ exerciseId: 'supino', weightKg: 80, reps: 8 }),
    );

    TestBed.resetTestingModule();
    const reopened = setupSessions(t.trainingDb);
    await TestBed.inject(TrainingSync).start();

    const session = await reopened.repository.activeSession();
    const [set] = await reopened.repository.setsOfSession(session!.id);
    expect((await reopened.outbox()).map((item) => item.url)).toEqual([
      `/api/v1/training/sessions/${session!.id}`,
      `/api/v1/training/sessions/${session!.id}/sets/${set.id}`,
    ]);
  });

  it('sends the write with its own time and leaves a newer change of the row alone', async () => {
    const t = setupGoals();
    await closeBeforeQueue(t.queue(), () => t.repository.set('daily_kcal', 2200));
    const old = (await t.repository.get('daily_kcal'))!;
    const newer = toLocalGoal(
      goalDto('daily_kcal', {
        value: 1900,
        clientUpdatedAt: new Date(old.clientUpdatedAt + 60_000).toISOString(),
      }),
    )!;
    await t.repository.applyRemote([newer]);

    TestBed.resetTestingModule();
    const reopened = setupGoals(t.trainingDb);
    await TestBed.inject(TrainingSync).start();

    // O servidor ignora o pedido mais velho do que o que já tem; a linha local segue a mais nova.
    expect((await reopened.outbox())[0].body).toMatchObject({
      clientUpdatedAt: new Date(old.clientUpdatedAt).toISOString(),
    });
    expect(await reopened.repository.value('daily_kcal')).toBe(1900);
  });

  it('keeps the mark when the queue has no space on start, and still pulls', async () => {
    const t = setupGoals();
    await closeBeforeQueue(t.queue(), () => t.repository.set('daily_kcal', 2200));

    TestBed.resetTestingModule();
    const reopened = setupGoals(t.trainingDb);
    vi.spyOn(reopened.db.outbox, 'add').mockRejectedValue(quota());
    await TestBed.inject(TrainingSync).start();

    expect(await marks(reopened.trainingDb)).toHaveLength(1);
    expect(reopened.pull.calls.length).toBeGreaterThan(0);
    expect(await reopened.repository.value('daily_kcal')).toBe(2200);
  });

  it('stops at the first refused write on requeue, keeping its mark and the later ones', async () => {
    const t = setupGoals();
    for (const value of [2000, 2100, 2200]) {
      await closeBeforeQueue(t.queue(), () => t.repository.set('daily_kcal', value));
    }
    const pending = await marks(t.trainingDb);
    expect(pending).toHaveLength(3);
    const enqueue = vi
      .fn<OfflineQueue['enqueue']>()
      .mockResolvedValue('queued')
      .mockResolvedValueOnce('queued')
      .mockRejectedValueOnce(quota());

    await expect(
      requeueUnsent(t.trainingDb, { enqueue } as unknown as OfflineQueue),
    ).rejects.toThrow('cheio');

    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(await marks(t.trainingDb)).toEqual(pending.slice(1));
  });

  it('never queues the mark of one account in the queue of another', async () => {
    const t = setupGoals();
    await closeBeforeQueue(t.queue(), () => t.repository.set('daily_kcal', 2200));

    // Outra pessoa entrou no aparelho e as telas da conta anterior ainda estão de pé, com a fila amarrada a ela.
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: QUEUE_BOUND_ACCOUNT, useValue: TEST_ACCOUNT }],
    });
    const reopened = setupGoals(t.trainingDb);
    reopened.account.signInAs('outra-conta');
    await TestBed.inject(TrainingSync).start();

    expect(await reopened.dbOf('outra-conta').outbox.toArray()).toEqual([]);
    expect(await reopened.outbox()).toEqual([]);
    expect(await marks(reopened.trainingDb)).toHaveLength(1);
  });
});
