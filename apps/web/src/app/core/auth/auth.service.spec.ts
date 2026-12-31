import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { networkProblem } from './api-problem';
import { TokenResponse } from './auth-api';
import { ME, problem, setupAuthService, tokens } from './auth.service.harness';

describe('AuthService', () => {
  const { api, service, session } = setupAuthService();

  describe('init', () => {
    it('authenticates when the refresh cookie is accepted and loads the user', async () => {
      api.refresh.mockResolvedValue(tokens('jwt-1'));
      await service().init();
      expect(service().status()).toBe('authenticated');
      expect(service().user()).toEqual(ME);
      expect(api.me).toHaveBeenCalledWith('jwt-1');
    });

    it('goes anonymous on 401 without redirecting (the guard decides)', async () => {
      api.refresh.mockRejectedValue(problem(401));
      const router = TestBed.inject(Router);
      const navigate = vi.spyOn(router, 'navigateByUrl');
      await service().init();
      expect(service().status()).toBe('anonymous');
      expect(navigate).not.toHaveBeenCalled();
    });

    it.each([
      ['no network', networkProblem()],
      ['404', problem(404)],
      ['503', problem(503)],
      ['429', problem(429, 'rate-limited')],
    ])('goes pending (not anonymous) on %s', async (_label, error) => {
      api.refresh.mockRejectedValue(error);
      await service().init();
      expect(service().status()).toBe('pending');
    });

    it('opens pending when the server is slow and corrects itself when it answers', async () => {
      let answer!: (value: TokenResponse) => void;
      api.refresh.mockReturnValue(new Promise<TokenResponse>((resolve) => (answer = resolve)));
      const done = service().init();
      await vi.advanceTimersByTimeAsync(3_000);
      await done;
      expect(service().status()).toBe('pending');

      answer(tokens('jwt-late'));
      await vi.advanceTimersByTimeAsync(0);
      expect(service().status()).toBe('authenticated');
    });

    it('is idempotent: a second call shares the first refresh', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      await Promise.all([service().init(), service().init()]);
      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('retries while pending and confirms when the server comes back', async () => {
      api.refresh.mockRejectedValueOnce(networkProblem());
      await service().init();
      expect(service().status()).toBe('pending');
      api.refresh.mockResolvedValue(tokens('jwt'));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(service().status()).toBe('authenticated');
    });

    it('retries as soon as the device comes back online', async () => {
      api.refresh.mockRejectedValueOnce(networkProblem());
      await service().init();
      api.refresh.mockResolvedValue(tokens('jwt'));
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expect(service().status()).toBe('authenticated');
    });
  });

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

  describe('paused guest', () => {
    it('marks the session as paused when the refresh is refused for that reason, and clears it on the next sign-in', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      await service().init();
      api.refresh.mockRejectedValue(problem(401, 'guest-paused'));
      expect(await service().renew()).toBe('unauthenticated');
      expect(service().status()).toBe('anonymous');
      expect(session().paused()).toBe(true);

      api.login.mockResolvedValue(tokens('jwt-2'));
      await service().login('bia@exemplo.com', 'senha');
      expect(session().paused()).toBe(false);
    });

    it('does not mark a plain 401 as paused', async () => {
      api.refresh.mockRejectedValue(problem(401));
      await service().init();
      expect(session().paused()).toBe(false);
    });
  });
});
