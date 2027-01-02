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

    it('tries again when the device comes back online while a renewal is still unanswered', async () => {
      api.refresh.mockRejectedValueOnce(networkProblem());
      await service().init();
      let fail!: (error: unknown) => void;
      api.refresh.mockReturnValueOnce(
        new Promise<TokenResponse>((_resolve, reject) => (fail = reject)),
      );
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refresh).toHaveBeenCalledTimes(2);

      // The network returns before the request sent without it has failed.
      api.refresh.mockResolvedValue(tokens('jwt'));
      window.dispatchEvent(new Event('online'));
      fail(networkProblem());
      await vi.advanceTimersByTimeAsync(0);
      expect(service().status()).toBe('authenticated');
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
