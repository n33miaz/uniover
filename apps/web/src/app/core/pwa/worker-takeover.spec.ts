import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_INSTALL_TIMEOUT_MS,
  takeOverNewWorker,
} from './worker-takeover';

class FakeWorker extends EventTarget {
  state = 'installed';
  readonly postMessage = vi.fn();

  become(state: string): void {
    this.state = state;
    this.dispatchEvent(new Event('statechange'));
  }
}

function setup() {
  const container = Object.assign(new EventTarget(), { controller: {} as object });
  const registration = {
    waiting: null as FakeWorker | null,
    installing: null as FakeWorker | null,
    update: vi.fn().mockResolvedValue(undefined),
  };
  const win = { navigator: { serviceWorker: container } } as unknown as Window;
  const withTimeout = <T>(promise: Promise<T>, ms: number) =>
    Promise.race([
      promise,
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms)),
    ]);
  const run = () =>
    takeOverNewWorker(win, registration as unknown as ServiceWorkerRegistration, withTimeout);
  return { container, registration, win, withTimeout, run };
}

describe('takeOverNewWorker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('has nothing to do without a window or a registration', async () => {
    const { registration, win, withTimeout } = setup();
    const worker = new FakeWorker();
    registration.waiting = worker;

    const asRegistration = registration as unknown as ServiceWorkerRegistration;
    await expect(takeOverNewWorker(null, asRegistration, withTimeout)).resolves.toBe(true);
    await expect(takeOverNewWorker(win, undefined, withTimeout)).resolves.toBe(true);
    expect(worker.postMessage).not.toHaveBeenCalled();
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('takes a worker that already activated without waiting for an event', async () => {
    const { registration, run } = setup();
    const worker = new FakeWorker();
    worker.state = 'activated';
    registration.waiting = worker;

    await expect(run()).resolves.toBe(true);
  });

  it('keeps waiting through states that are neither activated nor redundant', async () => {
    const { registration, run } = setup();
    const worker = new FakeWorker();
    registration.waiting = worker;
    const settled = vi.fn();
    const result = run();
    void result.then(settled);

    worker.become('activating');
    worker.become('something-new');
    await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toBe(false);
  });

  it('settles once and drops both listeners when the signals repeat', async () => {
    const { container, registration, run } = setup();
    const worker = new FakeWorker();
    registration.waiting = worker;
    const removeControl = vi.spyOn(container, 'removeEventListener');
    const removeState = vi.spyOn(worker, 'removeEventListener');
    const result = run();

    container.dispatchEvent(new Event('controllerchange'));
    container.dispatchEvent(new Event('controllerchange'));
    worker.become('redundant');

    await expect(result).resolves.toBe(true);
    expect(removeControl).toHaveBeenCalledTimes(1);
    expect(removeState).toHaveBeenCalledTimes(1);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
  });

  it('still waits for the takeover when the message cannot be sent', async () => {
    const { container, registration, run } = setup();
    const worker = new FakeWorker();
    worker.postMessage.mockImplementation(() => {
      throw new Error('terminated');
    });
    registration.waiting = worker;
    const result = run();

    container.dispatchEvent(new Event('controllerchange'));

    await expect(result).resolves.toBe(true);
  });

  it('succeeds when the replacement of a redundant worker already took control', async () => {
    const { container, registration, run } = setup();
    const worker = new FakeWorker();
    registration.waiting = worker;
    const result = run();

    container.controller = {};
    worker.become('redundant');

    await expect(result).resolves.toBe(true);
    expect(registration.update).not.toHaveBeenCalled();
  });

  it('gives up after a second worker is discarded too', async () => {
    const { registration, run } = setup();
    const first = new FakeWorker();
    const second = new FakeWorker();
    const third = new FakeWorker();
    registration.waiting = first;
    const result = run();

    registration.waiting = second;
    first.become('redundant');
    await vi.advanceTimersByTimeAsync(0);
    registration.waiting = third;
    second.become('redundant');

    await expect(result).resolves.toBe(false);
    expect(third.postMessage).not.toHaveBeenCalled();
  });

  it('takes the installed worker even if it is not listed as waiting', async () => {
    const { container, registration, run } = setup();
    const worker = new FakeWorker();
    registration.installing = worker;
    const result = run();
    await vi.advanceTimersByTimeAsync(0);

    container.dispatchEvent(new Event('controllerchange'));

    await expect(result).resolves.toBe(true);
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('finds nothing newer when the install is discarded', async () => {
    const { registration, run } = setup();
    const worker = new FakeWorker();
    worker.state = 'installing';
    registration.installing = worker;
    const result = run();
    await vi.advanceTimersByTimeAsync(0);

    registration.installing = null;
    worker.become('redundant');

    await expect(result).resolves.toBe(true);
    expect(worker.postMessage).not.toHaveBeenCalled();
  });

  it('reports failure when the install outlasts its deadline', async () => {
    const { registration, run } = setup();
    const worker = new FakeWorker();
    worker.state = 'installing';
    registration.installing = worker;
    const result = run();

    await vi.advanceTimersByTimeAsync(UPDATE_INSTALL_TIMEOUT_MS);

    await expect(result).resolves.toBe(false);
    expect(worker.postMessage).not.toHaveBeenCalled();
  });
});
