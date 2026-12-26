import { SESSION_LOCK, underSessionLock } from './session-lock';

/** Exclusive queue per name, like `navigator.locks.request` with its default options. */
class QueueLocks {
  readonly names: string[] = [];
  private tail: Promise<unknown> = Promise.resolve();

  readonly request = ((name: string, run: () => Promise<unknown>) => {
    this.names.push(name);
    const result = this.tail.then(run);
    this.tail = result.catch(() => undefined);
    return result;
  }) as LockManager['request'];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe('underSessionLock', () => {
  it('requests the lock shared by every tab under its fixed name', async () => {
    const locks = new QueueLocks();

    await expect(underSessionLock(locks, async () => 'done')).resolves.toBe('done');

    expect(SESSION_LOCK).toBe('uniover-refresh');
    expect(locks.names).toEqual([SESSION_LOCK]);
  });

  it('calls the lock manager as its own method', async () => {
    const locks = new QueueLocks();
    const request = vi.spyOn(locks, 'request');

    await underSessionLock(locks, async () => undefined);

    expect(request.mock.contexts).toEqual([locks]);
  });

  it('does not start the task before the lock is granted', async () => {
    const run = vi.fn(async () => 'late');
    let grant!: () => void;
    const locks = {
      request: ((_name: string, task: () => Promise<unknown>) =>
        new Promise<void>((resolve) => (grant = resolve)).then(task)) as LockManager['request'],
    };

    const result = underSessionLock(locks, run);
    expect(run).not.toHaveBeenCalled();
    grant();

    await expect(result).resolves.toBe('late');
    expect(run).toHaveBeenCalledOnce();
  });

  it('holds the next task until the current one resolves', async () => {
    const locks = new QueueLocks();
    const first = deferred<number>();
    const events: string[] = [];

    const one = underSessionLock(locks, () => {
      events.push('first started');
      return first.promise;
    });
    const two = underSessionLock(locks, async () => {
      events.push('second started');
      return 2;
    });
    await Promise.resolve();
    expect(events).toEqual(['first started']);
    first.resolve(1);

    await expect(Promise.all([one, two])).resolves.toEqual([1, 2]);
    expect(events).toEqual(['first started', 'second started']);
  });

  it('releases the lock when the task rejects and keeps the same error', async () => {
    const locks = new QueueLocks();
    const first = deferred<never>();
    const failure = new Error('synthetic failure');
    const next = vi.fn(async () => 'next');

    const one = underSessionLock(locks, () => first.promise);
    const two = underSessionLock(locks, next);
    const rejected = expect(one).rejects.toBe(failure);
    await Promise.resolve();
    expect(next).not.toHaveBeenCalled();
    first.reject(failure);

    await rejected;
    await expect(two).resolves.toBe('next');
  });

  it('passes on a refusal from the lock manager without running the task', async () => {
    const refusal = new Error('synthetic refusal');
    const run = vi.fn(async () => undefined);
    const locks = { request: (() => Promise.reject(refusal)) as LockManager['request'] };

    await expect(underSessionLock(locks, run)).rejects.toBe(refusal);
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an object without request', {} as Pick<LockManager, 'request'>],
  ])('runs the task at once when the lock manager is %s', async (_label, locks) => {
    const run = vi.fn(async () => 'direct');

    const result = underSessionLock(locks, run);
    expect(run).toHaveBeenCalledOnce();

    await expect(result).resolves.toBe('direct');
  });

  it('keeps the rejection of a task run without locks', async () => {
    const failure = new Error('synthetic failure');

    await expect(underSessionLock(undefined, () => Promise.reject(failure))).rejects.toBe(failure);
  });
});
