import { AUTO_APPLY_IDLE_MS, AUTO_APPLY_KEY, TAB_LOCK_NAME } from './pwa-update.service';
import {
  flush,
  navigate,
  settle,
  setup,
  stubLocks,
  stubReload,
  takeOver,
  useAutoApplyFakes,
  visibility,
} from './pwa-update.auto-apply-test-kit';

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  describe('quando pergunta à decisão', () => {
    /** A pessoa toca na tela antes de o worker novo chegar: só um momento de pausa o deixa entrar. */
    async function touched() {
      const made = setup();
      window.dispatchEvent(new Event('pointerdown'));
      await settle();
      expect(made.waiting.skips).not.toHaveBeenCalled();
      return made;
    }

    it('ignores the opening navigation and swaps on the next one', async () => {
      const { container, waiting } = await touched();
      const reload = stubReload();
      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();

      navigate();
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
      await takeOver(container);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(AUTO_APPLY_KEY)).not.toBeNull();
    });

    it('swaps on a hidden tab right after a tap: nobody sees the reload', async () => {
      const { waiting } = await touched();
      visibility('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await settle();
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });

    it('waits while the person is tapping or scrolling and swaps once the screen has been idle', async () => {
      vi.useFakeTimers();
      const { waiting } = setup();
      for (let elapsed = 0; elapsed < AUTO_APPLY_IDLE_MS * 2; elapsed += 2_000) {
        window.dispatchEvent(new Event(elapsed % 4_000 === 0 ? 'pointerdown' : 'scroll'));
        await vi.advanceTimersByTimeAsync(2_000);
      }
      expect(waiting.skips).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_IDLE_MS);
      expect(waiting.skips).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    });

    it('does nothing on the first install (no worker was in control before)', async () => {
      const { waiting } = setup({ controller: null });
      await flush();
      navigate();
      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('leaves the new version to the tap when the notice is on', async () => {
      const { waiting, service } = setup({ notice: true });
      await flush();
      navigate();
      navigate();
      await settle();
      expect(waiting.skips).not.toHaveBeenCalled();
      expect(service.noticeVisible()).toBe(true);
    });

    it('re-checks right before swapping: work that appears while asking the other tabs holds the swap', async () => {
      const { waiting, unsaved } = setup();
      let busy = false;
      unsaved.register(() => busy);
      // A consulta às outras abas é assíncrona (Web Locks): o trabalho aparece no meio dela.
      const query = vi.fn().mockImplementation(() => {
        busy = true;
        return Promise.resolve({ held: [{ name: TAB_LOCK_NAME }], pending: [] });
      });
      Object.defineProperty(window.navigator, 'locks', {
        value: { request: vi.fn().mockResolvedValue(undefined), query },
        configurable: true,
      });
      await settle();
      expect(query).toHaveBeenCalled();
      expect(waiting.skips).not.toHaveBeenCalled();
    });

    it('asks for the swap in the same task as the last check, so no work can start in between', async () => {
      const { waiting, unsaved } = setup();
      // Each check schedules a microtask; it can only have run if something awaited between the check and the swap.
      let lastCheckSettled = true;
      unsaved.register(() => {
        lastCheckSettled = false;
        queueMicrotask(() => (lastCheckSettled = true));
        return false;
      });
      const settledAtSwap: boolean[] = [];
      waiting.skips.mockImplementation(() => settledAtSwap.push(lastCheckSettled));
      await settle();
      expect(settledAtSwap).toEqual([false]);
    });
  });
});
