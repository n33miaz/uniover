import { holdTabLock, otherTabsMayBeOpen, otherWindowInUse } from './open-tabs';
import { TAB_LOCK_NAME, UPDATE_CACHE_CLEAR_TIMEOUT_MS } from './pwa-update-options';
import { type TimeLimit } from './stale-worker-cleanup';
import { CLIENTS_REPLY } from './sw-clients';
import { installFakeMessageChannel } from './sw-clients-test-kit';
import { answerTabBusyQueries, OTHER_TABS_ANSWER_TIMEOUT_MS } from './tab-busy';
import { FakeBroadcastChannel, installFakeBroadcastChannel } from './tab-busy-test-kit';

/** Lets the query through, as when it answers before the deadline. */
const inTime: TimeLimit = (promise) => promise;

/** The deadline passes without an answer. */
const tooLate: TimeLimit = () => Promise.resolve(undefined);

/** A lock snapshot with `tabs` app tabs (this one included) and a lock of someone else. */
function heldBy(tabs: number): LockManagerSnapshot {
  const held: LockInfo[] = Array.from({ length: tabs }, () => ({ name: TAB_LOCK_NAME }));
  return { held: [...held, { name: 'unrelated' }], pending: [] };
}

/** A window with the channels and timers of the test page and the given `navigator.locks`. */
function windowWith(locks: unknown): Window {
  const { MessageChannel, BroadcastChannel } = window as Window & typeof globalThis;
  return {
    navigator: { locks },
    MessageChannel,
    BroadcastChannel,
    setTimeout: (run: () => void, ms: number) => window.setTimeout(run, ms),
    clearTimeout: (timer: number) => window.clearTimeout(timer),
  } as unknown as Window;
}

/** A window whose lock snapshot shows `tabs` app tabs, or without Web Locks when `null`. */
function windowWithTabs(tabs: number | null): Window {
  if (tabs === null) return windowWith(undefined);
  return windowWith({ query: () => Promise.resolve(heldBy(tabs)) });
}

/** A waiting worker that lists `windows` app windows (this one included), or cannot tell when `null`. */
function workerListing(windows: number | null): ServiceWorker {
  return {
    postMessage: (_message: unknown, [port]: MessagePort[]) =>
      port.postMessage({ type: CLIENTS_REPLY, count: windows ?? 1, selfListed: windows !== null }),
  } as unknown as ServiceWorker;
}

describe('open tabs', () => {
  describe('otherTabsMayBeOpen', () => {
    it('finds another tab by the shared lock, within the deadline', async () => {
      const deadlines: number[] = [];
      const limit: TimeLimit = (promise, ms) => {
        deadlines.push(ms);
        return promise;
      };
      expect(await otherTabsMayBeOpen(windowWithTabs(2), limit)).toBe(true);
      expect(deadlines).toEqual([UPDATE_CACHE_CLEAR_TIMEOUT_MS]);
    });

    it.each([0, 1])('finds none with %i app locks held, ignoring other locks', async (tabs) => {
      expect(await otherTabsMayBeOpen(windowWithTabs(tabs), inTime)).toBe(false);
    });

    it('finds none when the snapshot lists no held locks', async () => {
      const win = windowWith({ query: () => Promise.resolve({}) });
      expect(await otherTabsMayBeOpen(win, inTime)).toBe(false);
    });

    it.each([
      ['there is no window', null, inTime],
      ['the browser has no Web Locks', windowWith(undefined), inTime],
      ['the locks cannot be queried', windowWith({}), inTime],
      ['the query misses the deadline', windowWithTabs(1), tooLate],
      [
        'the query fails',
        windowWith({ query: () => Promise.reject(new Error('refused')) }),
        inTime,
      ],
    ])('assumes there may be one when %s', async (_case, win, limit) => {
      expect(await otherTabsMayBeOpen(win, limit)).toBe(true);
    });
  });

  describe('otherWindowInUse', () => {
    let restoreMessages: () => void;
    let restoreBroadcast: () => void;
    let stops: (() => void)[];

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      restoreMessages = installFakeMessageChannel();
      restoreBroadcast = installFakeBroadcastChannel();
      stops = [];
    });

    afterEach(() => {
      stops.forEach((stop) => stop());
      restoreBroadcast();
      restoreMessages();
      vi.useRealTimers();
    });

    /** Opens another tab that answers the question; returns the spy that says whether it was asked. */
    function openTab(id: string, busy: boolean) {
      const isBusy = vi.fn<(strict: boolean) => boolean>(() => busy);
      stops.push(answerTabBusyQueries(window, isBusy, id));
      return isBusy;
    }

    /** Starts the question and lets every answer that needs no deadline arrive. */
    async function ask(win: Window, worker: ServiceWorker) {
      const settled = vi.fn<(inUse: boolean) => void>();
      void otherWindowInUse(win, worker, inTime).then(settled);
      await vi.advanceTimersByTimeAsync(0);
      return settled;
    }

    it.each([
      ['both sources count', 1, 1],
      ['only the worker counts', null, 1],
      ['only the locks count', 1, null],
    ])('asks nobody when this is the only window and %s', async (_case, tabs, windows) => {
      const isBusy = openTab('tab-b', true);
      const settled = await ask(windowWithTabs(tabs), workerListing(windows));
      expect(settled).toHaveBeenCalledExactlyOnceWith(false);
      expect(isBusy).not.toHaveBeenCalled();
    });

    it('is in use when another window has work in progress', async () => {
      const isBusy = openTab('tab-b', true);
      const settled = await ask(windowWithTabs(2), workerListing(2));
      expect(settled).toHaveBeenCalledExactlyOnceWith(true);
      expect(isBusy).toHaveBeenCalledExactlyOnceWith(true);
    });

    it.each([
      ['the locks see more windows', 3, 2],
      ['the worker sees more windows', 2, 3],
      ['only the worker counts', null, 3],
      ['only the locks count', 3, null],
    ])('waits for every known window when %s', async (_case, tabs, windows) => {
      openTab('tab-b', false);
      const oneAnswer = await ask(windowWithTabs(tabs), workerListing(windows));
      expect(oneAnswer).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS);
      expect(oneAnswer).toHaveBeenCalledExactlyOnceWith(false);

      openTab('tab-c', false);
      const bothAnswers = await ask(windowWithTabs(tabs), workerListing(windows));
      expect(bothAnswers).toHaveBeenCalledExactlyOnceWith(false);
    });

    it('still asks when nobody can count, and waits out the deadline for a busy answer', async () => {
      openTab('tab-b', false);
      const idle = await ask(windowWithTabs(null), workerListing(null));
      expect(idle).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(OTHER_TABS_ANSWER_TIMEOUT_MS);
      expect(idle).toHaveBeenCalledExactlyOnceWith(false);

      openTab('tab-c', true);
      const busy = await ask(windowWithTabs(null), workerListing(null));
      expect(busy).toHaveBeenCalledExactlyOnceWith(true);
      expect(FakeBroadcastChannel.openCount()).toBe(stops.length);
    });
  });

  describe('holdTabLock', () => {
    /** A window that receives page events and grants every lock request at once. */
    function pageWithLocks() {
      const released: boolean[] = [];
      const request = vi.fn(
        async (_name: string, _options: LockOptions, hold: () => Promise<void>) => {
          const index = released.push(false) - 1;
          await hold();
          released[index] = true;
        },
      );
      return { win: pageWith({ request }), request, released };
    }

    function pageWith(locks: unknown): Window {
      return Object.assign(new EventTarget(), { navigator: { locks } }) as unknown as Window;
    }

    async function show(win: Window, persisted: boolean) {
      win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
      await Promise.resolve();
    }

    async function hide(win: Window) {
      win.dispatchEvent(new Event('pagehide'));
      await new Promise((resolve) => setTimeout(resolve));
    }

    it('holds one shared lock while the page lives', async () => {
      const { win, request, released } = pageWithLocks();
      holdTabLock(win);
      await show(win, true);
      expect(request).toHaveBeenCalledExactlyOnceWith(
        TAB_LOCK_NAME,
        { mode: 'shared' },
        expect.any(Function),
      );
      expect(released).toEqual([false]);
    });

    it('lets go when the page leaves and takes it again only when it is restored', async () => {
      const { win, released } = pageWithLocks();
      holdTabLock(win);
      await hide(win);
      expect(released).toEqual([true]);

      await show(win, false);
      expect(released).toEqual([true]);

      await show(win, true);
      expect(released).toEqual([true, false]);
    });

    it.each([
      ['has no Web Locks', undefined],
      ['cannot request a lock', {}],
    ])('does nothing when the browser %s', (_case, locks) => {
      const win = pageWith(locks);
      const listen = vi.spyOn(win, 'addEventListener');
      holdTabLock(win);
      expect(listen).not.toHaveBeenCalled();
    });

    it('survives a refused lock and tries again when the page is restored', async () => {
      const request = vi.fn(() => Promise.reject(new Error('refused')));
      const win = pageWith({ request });
      holdTabLock(win);
      await hide(win);
      await show(win, true);
      expect(request).toHaveBeenCalledTimes(2);
    });
  });
});
