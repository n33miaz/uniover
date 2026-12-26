import { describe, expect, it, vi } from 'vitest';

import { coalesced, quiet } from './coalesce';

/** A task whose passes only finish when the test says so. */
function controlledTask() {
  const passes: { resolve: () => void; reject: (reason: Error) => void }[] = [];
  const task = vi.fn(
    () => new Promise<void>((resolve, reject) => passes.push({ resolve, reject })),
  );
  return { task, passes };
}

/** Lets every pending continuation run. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

describe('coalesced', () => {
  it('does not run the task until it is called', () => {
    const { task } = controlledTask();

    coalesced(task);

    expect(task).not.toHaveBeenCalled();
  });

  it('runs one pass for a single call and settles when it ends', async () => {
    const { task, passes } = controlledTask();
    const done = vi.fn();

    void coalesced(task)().then(done);
    await settle();
    expect(done).not.toHaveBeenCalled();

    passes[0].resolve();
    await settle();

    expect(done).toHaveBeenCalledTimes(1);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('turns a burst of calls during a pass into one extra pass that all of them wait for', async () => {
    const { task, passes } = controlledTask();
    const load = coalesced(task);
    const done = vi.fn();

    for (let i = 0; i < 4; i++) void load().then(done);
    expect(task).toHaveBeenCalledTimes(1);

    passes[0].resolve();
    await settle();
    expect(task).toHaveBeenCalledTimes(2);
    expect(done).not.toHaveBeenCalled();

    passes[1].resolve();
    await settle();
    expect(task).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(4);
  });

  it('adds another pass for a call that arrives during the extra pass', async () => {
    const { task, passes } = controlledTask();
    const load = coalesced(task);
    const done = vi.fn();

    void load();
    void load();
    passes[0].resolve();
    await settle();

    void load().then(done);
    passes[1].resolve();
    await settle();
    expect(task).toHaveBeenCalledTimes(3);
    expect(done).not.toHaveBeenCalled();

    passes[2].resolve();
    await settle();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh pass for a call made after the previous one ended', async () => {
    const task = vi.fn(async () => undefined);
    const load = coalesced(task);

    await load();
    await load();

    expect(task).toHaveBeenCalledTimes(2);
  });

  it('rejects every waiting caller on failure, drops the queued pass and recovers', async () => {
    const { task, passes } = controlledTask();
    const load = coalesced(task);
    const failure = new Error('closed');

    const first = load();
    const second = load();
    const outcome = Promise.allSettled([first, second]);
    passes[0].reject(failure);

    expect(await outcome).toEqual([
      { status: 'rejected', reason: failure },
      { status: 'rejected', reason: failure },
    ]);
    expect(task).toHaveBeenCalledTimes(1);

    const next = load();
    passes[1].resolve();
    await next;
    expect(task).toHaveBeenCalledTimes(2);
  });

  it('keeps separate wrappers independent', () => {
    const { task } = controlledTask();

    void coalesced(task)();
    void coalesced(task)();

    expect(task).toHaveBeenCalledTimes(2);
  });
});

describe('quiet', () => {
  it('runs the task on each call and leaves the failure handler alone on success', async () => {
    const task = vi.fn(async () => undefined);
    const onFail = vi.fn();
    const read = quiet(task, onFail);

    await read();
    await read();

    expect(task).toHaveBeenCalledTimes(2);
    expect(onFail).not.toHaveBeenCalled();
  });

  it('waits for the task before settling', async () => {
    const { task, passes } = controlledTask();
    const done = vi.fn();

    void quiet(task)().then(done);
    await settle();
    expect(done).not.toHaveBeenCalled();

    passes[0].resolve();
    await settle();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a rejection', () => Promise.reject(new Error('no database'))],
    [
      'a synchronous throw',
      (): Promise<void> => {
        throw new Error('no database');
      },
    ],
  ])('resolves and calls the failure handler once after %s', async (_, task) => {
    const onFail = vi.fn();

    await expect(quiet(task, onFail)()).resolves.toBeUndefined();

    expect(onFail).toHaveBeenCalledTimes(1);
  });

  it('resolves on failure when no handler is given', async () => {
    await expect(quiet(() => Promise.reject(new Error('no database')))()).resolves.toBeUndefined();
  });

  it('does not hide an error thrown by the failure handler', async () => {
    const broken = new Error('handler failed');
    const read = quiet(
      () => Promise.reject(new Error('no database')),
      () => {
        throw broken;
      },
    );

    await expect(read()).rejects.toBe(broken);
  });
});
