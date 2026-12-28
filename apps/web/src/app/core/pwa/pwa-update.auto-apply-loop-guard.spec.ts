import { AUTO_APPLY_RETRY_MS, AUTO_RECOVERY_GUARD_MS, LAST_RELOAD_KEY } from './pwa-update.service';
import { navigate, setup, stubReload, useAutoApplyFakes } from './pwa-update.auto-apply-test-kit';

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  describe('o segundo deploy dentro da guarda de laço (sem aviso)', () => {
    /** A janela acabou de recarregar por um deploy anterior (a marca da guarda vive no `sessionStorage`, que atravessa a recarga). */
    async function afterFirstReload() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      sessionStorage.setItem(LAST_RELOAD_KEY, String(Date.now()));
      const made = setup({ waiting: false });
      await vi.advanceTimersByTimeAsync(0);
      const reload = stubReload();
      return { ...made, reload };
    }

    it('reloads the window the guard held once the guard window has passed', async () => {
      const { container, reload, service } = await afterFirstReload();
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      // Dentro da janela: nada de laço, e sem aviso à vista.
      expect(reload).not.toHaveBeenCalled();
      expect(service.noticeVisible()).toBe(false);

      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('does not reload on a navigation inside the guard window', async () => {
      const { container, reload } = await afterFirstReload();
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      navigate();
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).not.toHaveBeenCalled();
    });

    it('still recovers at once from a missing screen chunk while it waits for the guard', async () => {
      const { container, reload, service } = await afterFirstReload();
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).not.toHaveBeenCalled();

      expect(service.recoverFromStaleShell()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('keeps waiting for the guard when a third deploy takes over inside the same window', async () => {
      const { container, reload } = await afterFirstReload();
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(0);
      navigate();
      await vi.advanceTimersByTimeAsync(0);
      expect(reload).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads by itself once the work that held it after the guard ends, with no navigation', async () => {
      const { container, reload, unsaved } = await afterFirstReload();
      let working = true;
      unsaved.register(() => working, 'secret');
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(AUTO_RECOVERY_GUARD_MS + 1_000);
      expect(reload).not.toHaveBeenCalled();
      working = false;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('reloads by itself once the work ends when another window swapped the worker, with no navigation', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const { container, unsaved } = setup({ waiting: false });
      await vi.advanceTimersByTimeAsync(0);
      const reload = stubReload();
      let working = true;
      unsaved.register(() => working, 'live');
      container.dispatchEvent(new Event('controllerchange'));
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS * 2);
      expect(reload).not.toHaveBeenCalled();
      working = false;
      await vi.advanceTimersByTimeAsync(AUTO_APPLY_RETRY_MS);
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });
});
