import { TestBed } from '@angular/core/testing';
import {
  UPDATE_ACTIVATE_TIMEOUT_MS,
  UPDATE_CACHE_CLEAR_TIMEOUT_MS,
  UPDATE_REFRESHING_KEY,
} from './pwa-update.service';
import { setup, stubReload, useAutoApplyFakes } from './pwa-update.auto-apply-test-kit';

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  describe('the app torn down in the middle of a swap', () => {
    it('does not reload, nor mark the storage of, the page that is open when the abandoned wait expires', async () => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      Object.defineProperty(window, 'fetch', {
        value: vi.fn().mockResolvedValue({ ok: false }),
        configurable: true,
      });
      const reload = stubReload();
      const abandoned = setup();
      await vi.advanceTimersByTimeAsync(100);
      expect(abandoned.waiting.skips).toHaveBeenCalledTimes(1);
      TestBed.resetTestingModule();
      sessionStorage.clear();

      // Another app instance, with another worker in control: the abandoned swap must not take it for its own new worker.
      setup({ waiting: false });
      await vi.advanceTimersByTimeAsync(UPDATE_ACTIVATE_TIMEOUT_MS + UPDATE_CACHE_CLEAR_TIMEOUT_MS);
      expect(reload).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(UPDATE_REFRESHING_KEY)).toBeNull();
    });
  });
});
