import { TestBed } from '@angular/core/testing';
import { UPDATE_CHECK_RETRY_MS, UPDATE_POLL_MS } from './pwa-update.service';
import { flush, setup, useAutoApplyFakes, visibility } from './pwa-update.auto-apply-test-kit';

describe('PwaUpdateService: troca automática do worker', () => {
  useAutoApplyFakes();

  describe('a busca de versão nova', () => {
    it('searches right at entry when a worker was already active, so a deploy is found on this open', async () => {
      const { registration } = setup({ waiting: false, active: true });
      await flush();
      expect(registration.update).toHaveBeenCalledTimes(1);
    });

    it('does not search again at entry on the very first install (the registration already fetched the worker)', async () => {
      const { registration } = setup({ waiting: false, controller: null });
      await flush();
      expect(registration.update).not.toHaveBeenCalled();
    });

    /** Os temporizadores falsos entram antes do serviço: é ele quem arma o intervalo. */
    async function pollingSetup() {
      vi.useFakeTimers();
      const made = setup({ waiting: false });
      await vi.advanceTimersByTimeAsync(0);
      made.registration.update.mockClear();
      return made;
    }

    it('repeats while the tab is in the foreground, so a tab left open all day still finds the new version', async () => {
      const { registration } = await pollingSetup();
      await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS);
      expect(registration.update).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS);
      expect(registration.update).toHaveBeenCalledTimes(2);
    });

    it('repeats a failed search shortly instead of waiting for the minimum interval', async () => {
      const { registration } = await pollingSetup();
      registration.update.mockRejectedValueOnce(new TypeError('network'));
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(registration.update).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(UPDATE_CHECK_RETRY_MS);
      expect(registration.update).toHaveBeenCalledTimes(2);
    });

    it('checks for a new version every minute', () => {
      expect(UPDATE_POLL_MS).toBe(60_000);
    });

    it('skips the search while the tab is hidden', async () => {
      const { registration } = await pollingSetup();
      visibility('hidden');
      await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS);
      expect(registration.update).not.toHaveBeenCalled();
    });

    it('stops searching when the app is torn down', async () => {
      const { registration } = await pollingSetup();
      TestBed.resetTestingModule();
      await vi.advanceTimersByTimeAsync(UPDATE_POLL_MS * 2);
      expect(registration.update).not.toHaveBeenCalled();
    });
  });
});
