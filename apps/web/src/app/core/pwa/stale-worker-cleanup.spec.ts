import { vi } from 'vitest';
import {
  clearRuntimeCaches,
  dropStaleWorker,
  pendingWorkerOutcome,
  TimeLimit,
} from './stale-worker-cleanup';

const PRECACHE = 'workbox-precache-v2-https://app/';
const ALL_CACHES = [PRECACHE, 'exercise-art', 'api-data', 'pages'];

// Como o do serviço: recusa ou prazo estourado viram `undefined`.
const limit: TimeLimit = <T>(promise: Promise<T>, ms: number) =>
  new Promise<T | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    const settle = (value: T | undefined) => {
      clearTimeout(timer);
      resolve(value);
    };
    promise.then(settle, () => settle(undefined));
  });

function cacheStorage(initial: string[] = ALL_CACHES) {
  const names = new Set(initial);
  return {
    names,
    keys: vi.fn(async () => [...names]),
    delete: vi.fn(async (name: string) => names.delete(name)),
  };
}

function fakeWindow(caches = cacheStorage()) {
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<{ ok: boolean }>>(async () => ({
    ok: true,
  }));
  return { caches, fetch, win: { caches, fetch } as unknown as Window };
}

function fakeRegistration(state: { waiting?: object; installing?: object } = { waiting: {} }) {
  const registration = {
    waiting: null as object | null,
    installing: null as object | null,
    ...state,
    update: vi.fn(async () => undefined),
    unregister: vi.fn(async () => true),
  };
  return { registration, asReal: registration as unknown as ServiceWorkerRegistration };
}

describe('stale-worker-cleanup: o que a troca de worker joga fora', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('clearRuntimeCaches', () => {
    it('removes the runtime caches and keeps the precache and the exercise art', async () => {
      const { win, caches } = fakeWindow();

      await clearRuntimeCaches(win, limit);

      expect([...caches.names]).toEqual([PRECACHE, 'exercise-art']);
    });

    it('does nothing without a window or without the Cache API', async () => {
      await expect(clearRuntimeCaches(null, limit)).resolves.toBeUndefined();
      await expect(clearRuntimeCaches({} as Window, limit)).resolves.toBeUndefined();
    });

    it.each(['keys', 'delete'] as const)('does not throw when caches.%s() rejects', async (api) => {
      const { win, caches } = fakeWindow();
      caches[api].mockRejectedValue(new Error('storage failed'));

      await expect(clearRuntimeCaches(win, limit)).resolves.toBeUndefined();
    });
  });

  describe('dropStaleWorker', () => {
    it('unregisters the worker, forgets the registration and removes only the precache', async () => {
      const { win, caches, fetch } = fakeWindow();
      const { registration, asReal } = fakeRegistration();
      const forget = vi.fn();

      await expect(dropStaleWorker(win, asReal, limit, forget)).resolves.toBe('dropped');

      expect(fetch).toHaveBeenCalledWith('/health/version', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      expect(registration.unregister).toHaveBeenCalledOnce();
      expect(forget).toHaveBeenCalledOnce();
      expect([...caches.names]).toEqual(['exercise-art', 'api-data', 'pages']);
    });

    it('also drops the old worker when the newer one is still installing', async () => {
      const { win } = fakeWindow();
      const { asReal } = fakeRegistration({ installing: {} });

      await expect(dropStaleWorker(win, asReal, limit, vi.fn())).resolves.toBe('dropped');
    });

    it('drops the old worker when a fresh update check finds a newer one', async () => {
      const { win } = fakeWindow();
      const { registration, asReal } = fakeRegistration({});
      registration.update.mockImplementation(async () => {
        registration.installing = {};
        return undefined;
      });

      await expect(dropStaleWorker(win, asReal, limit, vi.fn())).resolves.toBe('dropped');
    });

    it('drops the worker in a browser without the Cache API', async () => {
      const { fetch } = fakeWindow();
      const { registration, asReal } = fakeRegistration();

      await expect(
        dropStaleWorker({ fetch } as unknown as Window, asReal, limit, vi.fn()),
      ).resolves.toBe('dropped');
      expect(registration.unregister).toHaveBeenCalledOnce();
    });

    async function expectUntouched(
      outcome: 'kept' | 'nothing-newer',
      setup: {
        win: Window | null;
        state?: { waiting?: object };
        stillWanted?: () => boolean;
        arrange?: (registration: ReturnType<typeof fakeRegistration>['registration']) => void;
        caches: ReturnType<typeof cacheStorage>;
      },
    ) {
      const { registration, asReal } = fakeRegistration(setup.state);
      setup.arrange?.(registration);
      const forget = vi.fn();

      await expect(
        dropStaleWorker(setup.win, asReal, limit, forget, setup.stillWanted),
      ).resolves.toBe(outcome);

      expect(registration.unregister).not.toHaveBeenCalled();
      expect(forget).not.toHaveBeenCalled();
      expect([...setup.caches.names]).toEqual(ALL_CACHES);
    }

    it('has nothing to drop without a window or a registration', async () => {
      const { win, caches } = fakeWindow();

      await expectUntouched('nothing-newer', { win: null, caches });
      await expect(dropStaleWorker(win, undefined, limit, vi.fn())).resolves.toBe('nothing-newer');
      expect([...caches.names]).toEqual(ALL_CACHES);
    });

    it('keeps the worker when the browser has no fetch to probe the network with', async () => {
      const caches = cacheStorage();

      await expectUntouched('kept', { win: { caches } as unknown as Window, caches });
    });

    it('keeps the current worker when there is no newer one', async () => {
      const { win, caches, fetch } = fakeWindow();

      await expectUntouched('nothing-newer', { win, caches, state: {} });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('keeps the current worker when the update check rejects', async () => {
      const { win, caches } = fakeWindow();

      await expectUntouched('nothing-newer', {
        win,
        caches,
        state: {},
        arrange: (registration) => registration.update.mockRejectedValue(new Error('offline')),
      });
    });

    it('keeps the worker when the health probe answers with an error', async () => {
      const { win, caches, fetch } = fakeWindow();
      fetch.mockResolvedValue({ ok: false });

      await expectUntouched('kept', { win, caches });
    });

    it('keeps the worker when the health probe rejects', async () => {
      const { win, caches, fetch } = fakeWindow();
      fetch.mockRejectedValue(new TypeError('Failed to fetch'));

      await expectUntouched('kept', { win, caches });
    });

    it('keeps the worker when the health probe outlasts the time limit', async () => {
      vi.useFakeTimers();
      const { win, caches, fetch } = fakeWindow();
      fetch.mockReturnValue(new Promise(() => undefined));

      const done = expectUntouched('kept', { win, caches });
      await vi.runAllTimersAsync();

      await done;
    });

    it('keeps the worker when the drop stops being wanted during the probe', async () => {
      const { win, caches, fetch } = fakeWindow();
      let wanted = true;
      fetch.mockImplementation(async () => {
        wanted = false;
        return { ok: true };
      });

      await expectUntouched('kept', { win, caches, stillWanted: () => wanted });
    });

    it('keeps everything when the time limit passes a rejection on', async () => {
      const { win, caches } = fakeWindow();
      const { registration, asReal } = fakeRegistration();
      registration.unregister.mockRejectedValue(new Error('refused'));
      const forget = vi.fn();

      await expect(dropStaleWorker(win, asReal, (promise) => promise, forget)).resolves.toBe(
        'kept',
      );

      expect(forget).not.toHaveBeenCalled();
      expect([...caches.names]).toEqual(ALL_CACHES);
    });
  });

  describe('pendingWorkerOutcome', () => {
    it.each([{ waiting: {} }, { installing: {} }])(
      'reports a newer worker as kept, without touching it: %o',
      (state) => {
        const { registration, asReal } = fakeRegistration(state);

        expect(pendingWorkerOutcome(asReal)).toBe('kept');
        expect(registration.unregister).not.toHaveBeenCalled();
      },
    );

    it('has nothing newer without a registration or a pending worker', () => {
      expect(pendingWorkerOutcome(undefined)).toBe('nothing-newer');
      expect(pendingWorkerOutcome(fakeRegistration({}).asReal)).toBe('nothing-newer');
    });
  });
});
