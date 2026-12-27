import { commitRoutineWrites, type CommitTarget, type PendingWrite } from './routine-commit';
import { toLocalRoutine } from './routine';
import { routineDto, setupRoutines } from './routine-data-test-kit';

const ID = '01900000-0000-7000-8000-000000000001';

function setup() {
  const t = setupRoutines();
  const changed = vi.fn();
  const target: CommitTarget = { db: t.trainingDb, queue: t.queue(), changed };
  return { ...t, changed, target };
}

const creation = (): PendingWrite => ({
  written: toLocalRoutine(routineDto(ID)),
  previous: undefined,
  deleted: false,
});

describe('commitRoutineWrites', () => {
  it('writes the row, queues one PUT and reports the change', async () => {
    const t = setup();
    const write = creation();

    expect(await commitRoutineWrites(t.target, [write])).toBe(true);

    expect(await t.trainingDb.routines.get(ID)).toEqual(write.written);
    expect(await t.outbox()).toHaveLength(1);
    expect(t.changed).toHaveBeenCalledTimes(1);
  });

  it('writes and queues nothing when the precondition refuses', async () => {
    const t = setup();

    const result = await commitRoutineWrites(t.target, [creation()], undefined, async () => false);

    expect(result).toBe('refused');
    expect(await t.trainingDb.routines.count()).toBe(0);
    expect(await t.outbox()).toEqual([]);
    expect(t.changed).not.toHaveBeenCalled();
  });

  it('undoes the local write when the queue has no space', async () => {
    const t = setup();
    vi.spyOn(t.db.outbox, 'add').mockRejectedValue(
      Object.assign(new Error('full'), { name: 'QuotaExceededError' }),
    );

    expect(await commitRoutineWrites(t.target, [creation()])).toBe(false);

    expect(await t.trainingDb.routines.count()).toBe(0);
    expect(t.changed).toHaveBeenCalledTimes(2);
  });
});
