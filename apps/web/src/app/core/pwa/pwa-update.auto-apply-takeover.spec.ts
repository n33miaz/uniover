import {
  AUTO_APPLY_IDLE_MS,
  AUTO_APPLY_RETRY_MS,
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
} from './pwa-update.service';
import { SHELL_QUERY_TIMEOUT_MS } from './sw-shell';
import {
  navigate,
  settle,
  setup,
  stubReload,
  takeOver,
  useAutoApplyFakes,
} from './pwa-update.auto-apply-test-kit';

const ACTIVATE_WAIT_OVER_MS =
  UPDATE_ACTIVATE_TIMEOUT_MS + SHELL_QUERY_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS;

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  describe('a new worker that takes control only after the wait has expired', () => {
    /** The automatic swap has given up on the worker (no network to drop it), which may still take over later. */
    async function gaveUp() {
      const reload = stubReload();
      const fetch = vi.fn().mockResolvedValue({ ok: false });
      Object.defineProperty(window, 'fetch', { value: fetch, configurable: true });
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      const made = setup();
      await vi.advanceTimersByTimeAsync(100);
      expect(made.waiting.skips).toHaveBeenCalledTimes(1);
      return { ...made, reload, fetch };
    }

    const expire = () =>
      vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);

    function takeControl(made: Awaited<ReturnType<typeof gaveUp>>): void {
      made.container.controller = made.waiting;
      made.registration.waiting = null;
      made.container.dispatchEvent(new Event('controllerchange'));
    }

    it('does not reload a screen in use, and reloads once it has been idle', async () => {
      const made = await gaveUp();
      await expire();
      window.dispatchEvent(new Event('scroll'));
      takeControl(made);
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS - 1_000);
      expect(made.reload).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS + 1_000);
      expect(made.reload).toHaveBeenCalledTimes(1);
    });

    it('reloads a screen in use on the next navigation', async () => {
      const made = await gaveUp();
      await expire();
      window.dispatchEvent(new Event('pointerdown'));
      takeControl(made);
      await vi.advanceTimersByTimeAsync(0);
      expect(made.reload).not.toHaveBeenCalled();

      navigate();
      await vi.advanceTimersByTimeAsync(0);
      expect(made.reload).toHaveBeenCalledTimes(1);
    });

    it('still reloads at once for a missing code file while the screen never stops being used', async () => {
      const made = await gaveUp();
      await expire();
      window.dispatchEvent(new Event('scroll'));
      takeControl(made);
      for (let elapsed = 0; elapsed < AUTO_APPLY_IDLE_MS * 3; elapsed += 2_000) {
        window.dispatchEvent(new Event('scroll'));
        await vi.advanceTimersByTimeAsync(2_000);
      }
      expect(made.reload).not.toHaveBeenCalled();

      expect(made.service.recoverFromStaleShell()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(made.reload).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['idle', false],
      ['in use', true],
    ])(
      'does not stay on the old version when control arrives during the fallback, screen %s',
      async (_label, used) => {
        const made = await gaveUp();
        made.fetch.mockImplementation(async () => {
          if (used) window.dispatchEvent(new Event('scroll'));
          takeControl(made);
          return { ok: false };
        });
        await expire();
        expect(made.service.updateError()).toBe(false);
        expect(made.reload).toHaveBeenCalledTimes(used ? 0 : 1);

        await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS + AUTO_APPLY_RETRY_MS);
        expect(made.reload).toHaveBeenCalledTimes(1);
      },
    );
  });
});
