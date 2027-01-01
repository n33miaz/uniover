import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { problem, setupAuthService, tokens } from './auth.service.harness';

describe('AuthService', () => {
  const { api, service, session } = setupAuthService();

  describe('renewal', () => {
    it('schedules the refresh at 80% of the lifetime', async () => {
      api.refresh.mockResolvedValue(tokens('jwt-1', 600));
      await service().init();
      expect(api.refresh).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(479_000);
      expect(api.refresh).toHaveBeenCalledTimes(1);
      api.refresh.mockResolvedValue(tokens('jwt-2', 600));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(api.refresh).toHaveBeenCalledTimes(2);
    });

    it('renews on return to the tab when the token has less than 60 s left', async () => {
      api.refresh.mockResolvedValue(tokens('jwt-1', 600));
      await service().init();
      // A aba ficou oculta: os timers não rodaram, mas o relógio andou.
      vi.setSystemTime(Date.now() + 560_000);
      api.refresh.mockResolvedValue(tokens('jwt-2', 600));
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refresh).toHaveBeenCalledTimes(2);
    });

    it('does not renew on return to the tab when the token is still fresh', async () => {
      api.refresh.mockResolvedValue(tokens('jwt-1', 600));
      await service().init();
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('does one renewal at a time: concurrent calls share the refresh', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      await service().init();
      api.refresh.mockClear();
      let inFlight = 0;
      let peak = 0;
      api.refresh.mockImplementation(async () => {
        peak = Math.max(peak, ++inFlight);
        await new Promise((resolve) => setTimeout(resolve, 100));
        inFlight--;
        return tokens('jwt-2');
      });
      const all = Promise.all([service().renew(), service().renew(), service().renew()]);
      await vi.advanceTimersByTimeAsync(200);
      expect(await all).toEqual(['renewed', 'renewed', 'renewed']);
      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(peak).toBe(1);
    });

    it('takes the cross-tab lock before refreshing', async () => {
      const request = vi.fn((_name: string, callback: () => Promise<unknown>) => callback());
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
      api.refresh.mockResolvedValue(tokens('jwt'));
      await service().init();
      expect(request).toHaveBeenCalledWith('uniover-refresh', expect.any(Function));
    });

    it('waits and tries once more after a 409 conflict', async () => {
      api.refresh
        .mockRejectedValueOnce(problem(409, 'refresh-conflict'))
        .mockResolvedValueOnce(tokens('jwt'));
      const done = service().init();
      await vi.advanceTimersByTimeAsync(250);
      await done;
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(service().status()).toBe('authenticated');
    });

    it('does not loop on repeated 409: stays pending', async () => {
      api.refresh.mockRejectedValue(problem(409, 'refresh-conflict'));
      const done = service().init();
      await vi.advanceTimersByTimeAsync(250);
      await done;
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(service().status()).toBe('pending');
    });

    it('refresh reuse (401 after being authenticated) drops to anonymous and goes to sign-in with next', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      await service().init();
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/tv');

      api.refresh.mockRejectedValue(problem(401));
      expect(await service().renew()).toBe('unauthenticated');
      await vi.advanceTimersByTimeAsync(0);
      expect(service().status()).toBe('anonymous');
      expect(session().bearer()).toBeNull();
      expect(router.url).toBe('/entrar?next=%2Ftv');
    });
  });
});
