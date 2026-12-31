import { TestBed } from '@angular/core/testing';
import {
  AUTO_APPLY_GUARD_MS,
  AUTO_APPLY_KEY,
  AUTO_RECOVERY_GUARD_MS,
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
} from './pwa-update.service';
import { SHELL_QUERY_TIMEOUT_MS } from './sw-shell';
import {
  FakeWorker,
  setup,
  stubLocks,
  stubReload,
  useAutoApplyFakes,
} from './pwa-update.auto-apply-test-kit';
import { installFakeBroadcastChannel } from './tab-busy-test-kit';

/** The wait for the new worker has expired and the steps after it had time to run. */
const ACTIVATE_WAIT_OVER_MS =
  UPDATE_ACTIVATE_TIMEOUT_MS + SHELL_QUERY_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS;

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  /**
   * One opening of the app is one window life or several in a row, when it reloads: the marks in `sessionStorage` cross the
   * reload. `open` starts a life with the entry script the page was served with.
   */
  describe('at most one reload per opening', () => {
    let restoreChannel: () => void;
    let script: HTMLScriptElement | undefined;
    let reload: ReturnType<typeof stubReload>;

    beforeEach(() => {
      restoreChannel = installFakeBroadcastChannel();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      reload = stubReload();
    });

    afterEach(() => {
      script?.remove();
      restoreChannel();
    });

    /** `served`: the entry script the server delivers now; `null`: there is no network. */
    async function open(page: string, served: string | null, waiting: boolean) {
      TestBed.resetTestingModule();
      script?.remove();
      script = document.createElement('script');
      script.type = 'module';
      script.src = `/${page}`;
      document.head.append(script);
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockImplementation(async () => {
          if (served === null) throw new TypeError('offline');
          return new Response(`<script src="${served}" type="module"></script>`, { status: 200 });
        }),
        configurable: true,
      });
      const made = setup({ waiting });
      made.waiting.servesShell = page === served;
      // The page the reload brings starts covered: its first content ends the opening.
      made.service.markContentReady();
      await vi.advanceTimersByTimeAsync(0);
      return made;
    }

    /** The browser hands the open window over to `worker`. */
    async function handOver(made: Awaited<ReturnType<typeof open>>, worker: FakeWorker) {
      made.registration.waiting = null;
      made.container.controller = worker;
      made.container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
    }

    it('lets the new worker in at once when a slow network brought the old page back', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      expect(reload).toHaveBeenCalledTimes(1);

      // The reload got the stored page again, and the new worker is ready by now.
      const made = await open('main-OLD12345.js', 'main-NEW12345.js', true);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      await handOver(made, made.waiting);
      expect(reload).toHaveBeenCalledTimes(2);

      // The swap moved on, so its own guard holds again.
      const next = await open('main-NEW12345.js', 'main-NEXT1234.js', true);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS / 2);
      expect(next.waiting.skips).not.toHaveBeenCalled();
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it('does not reload the old page on entry again while the guard lasts', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS / 2);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('lets the new worker in at once, without a reload, when the page it reloaded to is already its version', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      const made = await open('main-NEW12345.js', 'main-NEW12345.js', true);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      await handOver(made, made.waiting);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS * 2);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps the page it reloaded to when the new worker of its version does not take over in time', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      expect(reload).toHaveBeenCalledTimes(1);

      const made = await open('main-NEW12345.js', 'main-NEW12345.js', true);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ACTIVATE_WAIT_OVER_MS);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(made.registration.unregister).not.toHaveBeenCalled();
      expect(made.service.updateReady()).toBe(false);
      expect(made.service.updateError()).toBe(false);
      expect(made.service.showSkeleton()).toBe(false);

      // The worker takes over when it can, still with no reload.
      await handOver(made, made.waiting);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS * 2);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['reloads an old page', 'main-OLD12345.js', 1],
      ['keeps a page that is already of the new version', 'main-NEW12345.js', 0],
    ])(
      '%s when the person taps and the new worker does not take over in time',
      async (_label, page, reloads) => {
        // Inside the guard window nothing swaps by itself: the request comes from the tap.
        sessionStorage.setItem(AUTO_APPLY_KEY, String(Date.now()));
        const made = await open(page, page, true);
        made.waiting.servesShell = page === 'main-NEW12345.js';
        expect(made.waiting.skips).not.toHaveBeenCalled();
        void made.service.applyUpdate();
        await vi.advanceTimersByTimeAsync(ACTIVATE_WAIT_OVER_MS);
        expect(made.waiting.skips).toHaveBeenCalledTimes(1);
        expect(reload).toHaveBeenCalledTimes(reloads);
        expect(made.registration.unregister).toHaveBeenCalledTimes(reloads);
        expect(made.service.updateError()).toBe(false);
      },
    );

    it('does not reload on return to the app right after the swap already reloaded it', async () => {
      const first = await open('main-OLD12345.js', null, true);
      first.waiting.servesShell = false;
      await handOver(first, first.waiting);
      expect(reload).toHaveBeenCalledTimes(1);

      // Another version went out meanwhile: it waits, instead of a second reload in a row.
      await open('main-NEW12345.js', 'main-NEXT1234.js', false);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS);
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it('waits when another window swaps the worker right after this one reloaded on entry', async () => {
      await open('main-OLD12345.js', 'main-NEW12345.js', false);
      expect(reload).toHaveBeenCalledTimes(1);

      const made = await open('main-OLD12345.js', 'main-NEW12345.js', false);
      await handOver(made, made.waiting);
      expect(reload).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['idle', () => undefined],
      ['in use', () => window.dispatchEvent(new Event('pointerdown'))],
    ])(
      'keeps a window %s on the version another window activated, with no reload',
      async (_label, use) => {
        const made = await open('main-NEW12345.js', 'main-NEW12345.js', false);
        use();
        await handOver(made, made.waiting);
        expect(made.waiting.shellAsked).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS);
        expect(reload).not.toHaveBeenCalled();
        expect(made.service.updateReady()).toBe(false);
      },
    );

    it('reloads the window once when another window activated a different version', async () => {
      const made = await open('main-OLD12345.js', null, false);
      made.waiting.servesShell = false;
      await handOver(made, made.waiting);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('stays as it is with no network, and updates once when the network is back', async () => {
      const made = await open('main-OLD12345.js', null, false);
      made.registration.update.mockRejectedValue(new TypeError('offline'));
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS);
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.noticeVisible()).toBe(false);

      made.registration.update.mockImplementation(async () => {
        made.registration.waiting = made.waiting;
        made.registration.installing = made.waiting;
        made.registration.dispatchEvent(new Event('updatefound'));
      });
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      made.waiting.servesShell = false;
      await handOver(made, made.waiting);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('repeats an update that keeps failing quietly: at most once per guard window, with no reload and no notice', async () => {
      const made = await open('main-OLD12345.js', null, true);
      made.waiting.windows = 2;
      stubLocks(2);
      const cycles = 4;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_GUARD_MS * cycles);
      expect(made.waiting.skips.mock.calls.length).toBeGreaterThan(1);
      expect(made.waiting.skips.mock.calls.length).toBeLessThanOrEqual(cycles);
      expect(reload).not.toHaveBeenCalled();
      expect(made.service.noticeVisible()).toBe(false);
      expect(made.service.showSkeleton()).toBe(false);
    });

    it('comes back to the same address after an update that arrived in use', async () => {
      const assign = vi.fn();
      vi.spyOn(window, 'location', 'get').mockReturnValue({
        ...window.location,
        pathname: '/treino/hoje',
        search: '?dia=2',
        hash: '',
        href: 'http://localhost/treino/hoje?dia=2',
        reload,
        assign,
      } as Location);
      const made = await open('main-OLD12345.js', null, true);
      made.waiting.servesShell = false;
      await handOver(made, made.waiting);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(assign).not.toHaveBeenCalled();
    });
  });
});
