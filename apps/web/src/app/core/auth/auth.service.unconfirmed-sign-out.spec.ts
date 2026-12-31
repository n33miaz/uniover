import 'fake-indexeddb/auto';
import { TestBed } from '@angular/core/testing';
import { MODULE_PREFS_KEY } from '../modules/module-prefs';
import { networkProblem } from './api-problem';
import { dbGet, dbPut, problem, setupAuthService, tokens } from './auth.service.harness';
import { SignOutMark } from './sign-out-mark';

describe('AuthService', () => {
  const { api, deviceKeys, page, openPage, service, session } = setupAuthService();

  describe('a sign-out the server did not confirm', () => {
    /** Entra e sai sem rede: o servidor não ficou sabendo e o cookie dele continua valendo. */
    async function leaveOffline() {
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');
      api.logout.mockRejectedValueOnce(networkProblem());
      expect(await service().logout()).toBe(false);
      for (const fn of [api.refresh, api.logout, api.me]) fn.mockClear();
    }

    /** Abre o app de novo e deixa os pedidos dele terminarem. */
    async function reopen() {
      openPage();
      await service().init();
      await vi.advanceTimersByTimeAsync(0);
    }

    const expectSignedOut = () => {
      expect(service().status()).toBe('anonymous');
      expect(session().bearer()).toBeNull();
      expect(session().accountId()).toBeNull();
      expect(api.me).not.toHaveBeenCalled();
    };

    it('opening the app again ends the session on the server and never signs in by itself', async () => {
      await leaveOffline();
      api.refresh.mockResolvedValue(tokens('only-to-leave'));

      await reopen();

      expectSignedOut();
      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.logout.mock.calls).toEqual([['only-to-leave']]);
    });

    it('opens signed out at once, without waiting for the server', async () => {
      await leaveOffline();
      api.refresh.mockReturnValue(new Promise(() => undefined));
      openPage();
      await service().init();
      expectSignedOut();
    });

    it('a page closed in the middle of the sign-out finishes it on the next opening', async () => {
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');
      api.me.mockClear();
      api.logout.mockReturnValueOnce(new Promise(() => undefined));
      void service().logout();
      await vi.advanceTimersByTimeAsync(0);

      api.refresh.mockResolvedValue(tokens('only-to-leave'));
      await reopen();

      expectSignedOut();
      expect(api.logout).toHaveBeenLastCalledWith('only-to-leave');
    });

    const mark = () => TestBed.inject(SignOutMark);

    it('once the server confirmed, the next opening is an ordinary one', async () => {
      await leaveOffline();
      api.refresh.mockResolvedValueOnce(tokens('only-to-leave'));
      await reopen();
      expect(mark().isSet()).toBe(false);

      api.refresh.mockResolvedValue(tokens('jwt-2'));
      await reopen();
      expect(service().status()).toBe('authenticated');
      expect(api.logout).toHaveBeenCalledTimes(1);
    });

    it.each([401, 403])(
      'a renewal refused with %i means the session is already gone: nothing else is asked',
      async (status) => {
        await leaveOffline();
        api.refresh.mockRejectedValue(problem(status));
        await reopen();
        expectSignedOut();
        expect(api.logout).not.toHaveBeenCalled();
        expect(mark().isSet()).toBe(false);
      },
    );

    it.each([
      ['no connection', networkProblem()],
      ['503', problem(503)],
      ['429', problem(429, 'rate-limited')],
    ])('with %s on the renewal it waits for the next opening', async (_label, error) => {
      await leaveOffline();
      api.refresh.mockRejectedValueOnce(error);
      await reopen();
      expectSignedOut();
      expect(api.logout).not.toHaveBeenCalled();
      expect(mark().isSet()).toBe(true);

      api.refresh.mockResolvedValue(tokens('only-to-leave'));
      await reopen();
      expectSignedOut();
      expect(api.logout.mock.calls).toEqual([['only-to-leave']]);
      expect(mark().isSet()).toBe(false);
    });

    it('when the renewal works and the sign-out does not, it waits for the next opening too', async () => {
      await leaveOffline();
      api.refresh.mockResolvedValue(tokens('only-to-leave'));
      api.logout.mockRejectedValueOnce(problem(503));
      await reopen();
      expectSignedOut();
      expect(mark().isSet()).toBe(true);

      await reopen();
      expectSignedOut();
      expect(api.logout).toHaveBeenCalledTimes(2);
      expect(mark().isSet()).toBe(false);
    });

    it('does not insist by itself: it tries again when the connection returns', async () => {
      await leaveOffline();
      api.refresh.mockRejectedValue(networkProblem());
      await reopen();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(api.refresh).toHaveBeenCalledTimes(1);

      deviceKeys.hasKey.mockResolvedValue(false);
      api.refresh.mockResolvedValue(tokens('only-to-leave'));
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
      expectSignedOut();
      expect(api.logout.mock.calls).toEqual([['only-to-leave']]);
      expect(mark().isSet()).toBe(false);
    });

    it('coming back to the app counts as opening it, at most once every 30 s', async () => {
      await leaveOffline();
      api.refresh.mockRejectedValue(networkProblem());
      await reopen();
      const comeBack = async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(0);
      };

      await comeBack();
      expect(api.refresh).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      await comeBack();
      await comeBack();
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expectSignedOut();
    });

    it('a lost renewal from before the sign-out is still recovered, not replayed', async () => {
      page.marked = true;
      await leaveOffline();
      expect(page.marked).toBe(false);

      // The sign-in cleared the old doubt; this one was born afterwards and has to outlive the sign-out.
      openPage();
      mark().clear();
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');
      page.marked = true;
      api.logout.mockRejectedValueOnce(networkProblem());
      await service().logout();
      expect(page.marked).toBe(true);
    });

    it('with no usable token in memory, leaving asks for one only to end the session', async () => {
      api.refresh.mockRejectedValueOnce(networkProblem());
      await service().init();
      expect(service().status()).toBe('pending');

      api.refresh.mockResolvedValue(tokens('only-to-leave'));
      expect(await service().logout()).toBe(true);
      expectSignedOut();
      expect(api.logout.mock.calls).toEqual([['only-to-leave']]);
      expect(mark().isSet()).toBe(false);
    });

    it('a session the server had already ended leaves nothing pending', async () => {
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');
      api.logout.mockRejectedValue(problem(401));
      api.refresh.mockRejectedValue(problem(401));
      expect(await service().logout()).toBe(true);
      expect(mark().isSet()).toBe(false);
    });
  });

  describe('unauthorized answers never erase local data', () => {
    it('a 401 from refresh keeps the module preferences and the offline records', async () => {
      localStorage.setItem(MODULE_PREFS_KEY, '[{"id":"tv","size":"wide","enabled":false}]');
      await dbPut('na-fila');
      api.refresh.mockRejectedValue(problem(401));
      await service().init();
      expect(service().status()).toBe('anonymous');
      expect(localStorage.getItem(MODULE_PREFS_KEY)).toContain('wide');
      expect(await dbGet()).toBe('na-fila');
    });

    it('being offline keeps everything and stays pending', async () => {
      localStorage.setItem(MODULE_PREFS_KEY, '[]');
      await dbPut('na-fila');
      api.refresh.mockRejectedValue(networkProblem());
      await service().init();
      expect(service().status()).toBe('pending');
      expect(await dbGet()).toBe('na-fila');
    });
  });
});
