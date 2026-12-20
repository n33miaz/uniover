import { ParallelPrecacheController, runLimited } from './sw-precache';

interface Pending {
  request: Request;
  finish: (error?: Error) => void;
}

/** Replaces the strategy's network+cache step with one the test finishes by hand, counting the requests in flight. */
function stubStrategy(controller: ParallelPrecacheController) {
  const pending: Pending[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  controller.strategy.handleAll = ((options: { request: Request }) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const done = new Promise<void>((resolve, reject) => {
      pending.push({
        request: options.request,
        finish: (error) => {
          inFlight--;
          if (error) reject(error);
          else resolve();
        },
      });
    });
    return [done.then(() => new Response('')), done];
  }) as unknown as typeof controller.strategy.handleAll;
  return {
    pending,
    maxInFlight: () => maxInFlight,
  };
}

function installEvent() {
  const waited: Promise<unknown>[] = [];
  const event = {
    type: 'install',
    waitUntil: (promise: Promise<unknown>) => waited.push(promise),
  } as unknown as Parameters<ParallelPrecacheController['install']>[0];
  return { event, waited };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function finishAll(pending: Pending[]): Promise<void> {
  while (pending.length > 0) {
    const batch = pending.splice(0);
    for (const item of batch) item.finish();
    await flush();
  }
}

describe('sw-precache: the new worker fetches the shell a few files at a time', () => {
  const entries = Array.from({ length: 10 }, (_, i) => `/chunk-${i}.js`);

  it('keeps several shell requests in flight during install, never more than the limit', async () => {
    const controller = new ParallelPrecacheController(3);
    controller.addToCacheList(entries);
    const stub = stubStrategy(controller);
    const { event, waited } = installEvent();

    const install = controller.install(event);
    await flush();
    expect(stub.pending.length).toBe(3);
    await finishAll(stub.pending);
    await install;

    expect(stub.maxInFlight()).toBe(3);
    expect(waited.length).toBe(1);
  });

  it('asks every file once, revisioned ones past the HTTP cache and hashed ones through it', async () => {
    const controller = new ParallelPrecacheController(4);
    controller.addToCacheList(['/chunk-a.js', { url: '/', revision: 'r1' }, { url: '/tv/', revision: 'r1' }]);
    const stub = stubStrategy(controller);
    const seen: Request[] = [];
    const { event } = installEvent();

    const install = controller.install(event);
    await flush();
    seen.push(...stub.pending.map((item) => item.request));
    await finishAll(stub.pending);
    await install;

    const modes = Object.fromEntries(seen.map((r) => [new URL(r.url).pathname, r.cache]));
    expect(modes).toEqual({ '/chunk-a.js': 'default', '/': 'reload', '/tv/': 'reload' });
  });

  it('fails the install when one file fails, so the old worker stays in charge', async () => {
    const controller = new ParallelPrecacheController(2);
    controller.addToCacheList(entries);
    const stub = stubStrategy(controller);
    const { event } = installEvent();

    const install = controller.install(event);
    await flush();
    stub.pending.shift()!.finish(new Error('bad-precaching-response'));

    await expect(install).rejects.toThrow('bad-precaching-response');
  });
});

describe('runLimited', () => {
  it('runs every item and resolves on an empty list', async () => {
    const done: number[] = [];
    await runLimited([1, 2, 3, 4, 5], 2, async (n) => {
      done.push(n);
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5]);
    await expect(runLimited([], 2, async () => undefined)).resolves.toBeUndefined();
  });

  it('starts nothing new after a failure', async () => {
    const started: number[] = [];
    await expect(
      runLimited([1, 2, 3, 4], 1, async (n) => {
        started.push(n);
        if (n === 2) throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(started).toEqual([1, 2]);
  });
});
