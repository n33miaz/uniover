import 'fake-indexeddb/auto';
import { MODULE_PREFS_KEY } from '../modules/module-prefs';
import { ApiProblem, networkProblem } from './api-problem';
import { TokenResponse } from './auth-api';
import { SESSION_CHANNEL } from './auth.service';
import { dbGet, dbPut, problem, setupAuthService, tokens } from './auth.service.harness';

describe('AuthService', () => {
  const { api, service, session } = setupAuthService();

  describe('login and logout', () => {
    it('login stores the session in memory only', async () => {
      api.login.mockResolvedValue(tokens('eyJ.secret.token'));
      await service().login('dono@exemplo.com', 'senha');
      expect(service().status()).toBe('authenticated');
      expect(session().bearer()).toBe('eyJ.secret.token');
      const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      expect(stored).not.toContain('eyJ');
    });

    it('a signed-out tab picks up a sign-in done in another tab of the same browser', async () => {
      api.refresh.mockRejectedValueOnce(problem(401));
      await service().init();
      expect(service().status()).toBe('anonymous');

      // Other tab: it signs in and tells the tabs that share its cookie, never the token itself.
      const heard: unknown[] = [];
      const other = new BroadcastChannel(SESSION_CHANNEL);
      other.onmessage = (event) => heard.push(event.data);
      try {
        await service().signInWithTokens(tokens('eyJ.esta-aba.token'));
        await vi.waitFor(() => expect(heard).toEqual(['signed-in']));
        session().clear('anonymous');

        api.refresh.mockResolvedValue(tokens('da-outra-aba'));
        other.postMessage('signed-in');
        await vi.waitFor(() => expect(service().status()).toBe('authenticated'));
        expect(session().bearer()).toBe('da-outra-aba');
      } finally {
        other.close();
      }
    });

    it('a sign-in notice that arrives while the first refresh is in flight is not lost', async () => {
      // The first refresh left before the other tab's cookie existed: its 401 is stale.
      let refuse: (error: unknown) => void = () => undefined;
      api.refresh.mockReturnValueOnce(new Promise((_, reject) => (refuse = reject)));
      const init = service().init();
      expect(service().status()).toBe('unknown');

      const other = new BroadcastChannel(SESSION_CHANNEL);
      const probe = new BroadcastChannel(SESSION_CHANNEL);
      const heard: unknown[] = [];
      probe.onmessage = (event) => heard.push(event.data);
      try {
        other.postMessage('signed-in');
        await vi.waitFor(() => expect(heard).toEqual(['signed-in']));

        api.refresh.mockResolvedValue(tokens('da-outra-aba'));
        refuse(problem(401));
        await init;
        await vi.waitFor(() => expect(service().status()).toBe('authenticated'));
        expect(session().bearer()).toBe('da-outra-aba');
        expect(api.refresh).toHaveBeenCalledTimes(2);
      } finally {
        other.close();
        probe.close();
      }
    });

    it.each([['this tab'], ['the other tab']])(
      'two tabs signing in to different accounts at once end on the account of the shared cookie (%s answered last)',
      async (last) => {
        // The browser keeps one refresh cookie: the last answer that set it wins, for every tab.
        let cookie = 'none';
        api.refresh.mockImplementation(async () =>
          cookie === 'none' ? Promise.reject(problem(401)) : tokens(`renewed-${cookie}`),
        );
        await service().init();
        expect(service().status()).toBe('anonymous');

        let answerLogin!: () => void;
        api.login.mockReturnValue(
          new Promise<TokenResponse>((resolve) => {
            answerLogin = () => {
              cookie = 'B';
              resolve(tokens('signed-in-B'));
            };
          }),
        );
        const other = new BroadcastChannel(SESSION_CHANNEL);
        const probe = new BroadcastChannel(SESSION_CHANNEL);
        const heard: unknown[] = [];
        probe.onmessage = (event) => heard.push(event.data);
        const otherTabSignsIn = async () => {
          cookie = 'A';
          other.postMessage('signed-in');
          await vi.waitFor(() => expect(heard).toContain('signed-in'));
        };
        try {
          const login = service().login('b@exemplo.com', 'senha');
          if (last === 'this tab') {
            await otherTabSignsIn();
            answerLogin();
            await login;
          } else {
            answerLogin();
            await login;
            await otherTabSignsIn();
          }
          await vi.waitFor(() => expect(session().bearer()).toMatch(new RegExp(`-${cookie}$`)));
          expect(service().status()).toBe('authenticated');
        } finally {
          other.close();
          probe.close();
        }
      },
    );

    it('signInWithTokens opens the session of an entry done elsewhere (the QR confirmed on the phone), in memory only', async () => {
      await service().signInWithTokens(tokens('eyJ.do-qr.token'));
      expect(service().status()).toBe('authenticated');
      expect(session().bearer()).toBe('eyJ.do-qr.token');
      expect(api.me).toHaveBeenCalledWith('eyJ.do-qr.token');
      expect(api.login).not.toHaveBeenCalled();
      const stored = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      expect(stored).not.toContain('eyJ');
      // Renovação agendada como em qualquer entrada: pouco antes de o token vencer o refresh é chamado.
      api.refresh.mockResolvedValue(tokens('renovado'));
      await vi.advanceTimersByTimeAsync(600 * 1000 * 0.8 + 1000);
      expect(api.refresh).toHaveBeenCalled();
    });

    it('login lets the API problem reach the caller', async () => {
      api.login.mockRejectedValue(problem(401));
      await expect(service().login('a@b.c', 'x')).rejects.toBeInstanceOf(ApiProblem);
      expect(service().status()).toBe('unknown');
    });

    it('logout calls the API, clears memory and leaves local data alone', async () => {
      localStorage.setItem(MODULE_PREFS_KEY, '[{"id":"tv","size":"small","enabled":true}]');
      await dbPut('pendente');
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');

      expect(await service().logout()).toBe(true);
      expect(api.logout).toHaveBeenCalledWith('jwt');
      expect(service().status()).toBe('anonymous');
      expect(session().bearer()).toBeNull();
      expect(service().user()).toBeNull();
      expect(localStorage.getItem(MODULE_PREFS_KEY)).not.toBeNull();
      expect(await dbGet()).toBe('pendente');
    });

    it('a renewal that comes back after logout does not bring the session back', async () => {
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');
      let finish!: (value: TokenResponse) => void;
      api.refresh.mockReturnValue(new Promise<TokenResponse>((resolve) => (finish = resolve)));

      const renewing = service().renew();
      await service().logout();
      finish(tokens('late-token'));

      expect(await renewing).toBe('unauthenticated');
      expect(service().status()).toBe('anonymous');
      expect(session().bearer()).toBeNull();
    });

    it('a renewal refused after logout does not touch the new state either', async () => {
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');
      let fail!: (reason: unknown) => void;
      api.refresh.mockReturnValue(new Promise<TokenResponse>((_, reject) => (fail = reject)));

      const renewing = service().renew();
      await service().logout();
      fail(problem(401));

      expect(await renewing).toBe('unauthenticated');
      expect(service().status()).toBe('anonymous');
    });

    it('logout without a server answer still clears memory and reports it', async () => {
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');
      api.logout.mockRejectedValue(networkProblem());
      expect(await service().logout()).toBe(false);
      expect(service().status()).toBe('anonymous');
    });
  });
});
