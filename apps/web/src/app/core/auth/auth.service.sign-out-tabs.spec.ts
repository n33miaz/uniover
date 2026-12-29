import { Component, EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import 'fake-indexeddb/auto';
import { SessionState } from '../session/session-state';
import { networkProblem } from './api-problem';
import { AuthApi, TokenResponse } from './auth-api';
import { AuthService, SESSION_CHANNEL } from './auth.service';
import { DEVICE_KEYS } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';
import { SignOutMark } from './sign-out-mark';
import { StepUpService } from './step-up/step-up.service';

@Component({ template: '' })
class Blank {}

const ME = { id: 'u1', email: 'dono@exemplo.com', displayName: 'Dono' };
const tokens = (name: string, expiresIn = 600): TokenResponse => ({
  accessToken: name,
  expiresIn,
});

describe('AuthService', () => {
  const api = {
    login: vi.fn(),
    refresh: vi.fn(),
    logout: vi.fn(),
    me: vi.fn(),
    updateMe: vi.fn(),
    refreshChallenge: vi.fn(),
  };
  const stepUp = { confirm: vi.fn() };
  const deviceKeys = {
    create: vi.fn(),
    hasKey: vi.fn(),
    publicKey: vi.fn(),
    sign: vi.fn(),
    discard: vi.fn(),
  };
  // A marca vive fora do TestBed: recriar o módulo equivale a recarregar a página, e a marca (no localStorage) sobrevive.
  let marked = false;
  const marker = {
    isSet: () => marked,
    isPending: () => marked,
    isProving: () => false,
    hasHistory: () => marked,
    prove: () => void (marked = true),
    set: () => void (marked = true),
    settle: () => void (marked = false),
    clear: () => void (marked = false),
  };

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    localStorage.clear();
    sessionStorage.clear();
    for (const fn of [...Object.values(api), ...Object.values(deviceKeys), stepUp.confirm])
      fn.mockReset();
    marked = false;
    deviceKeys.hasKey.mockResolvedValue(false);
    deviceKeys.publicKey.mockResolvedValue(null);
    deviceKeys.discard.mockResolvedValue(undefined);
    api.me.mockResolvedValue(ME);
    api.logout.mockResolvedValue(undefined);
    openPage();
  });

  /** Uma página nova do app: tudo o que vive em memória recomeça, o armazenamento do aparelho fica. */
  function openPage() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'entrar', component: Blank },
          { path: '', component: Blank },
        ]),
        { provide: AuthApi, useValue: api },
        { provide: StepUpService, useValue: stepUp },
        { provide: DEVICE_KEYS, useValue: deviceKeys },
        { provide: REFRESH_MARKER, useValue: marker },
      ],
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    // Os arquivos de teste dividem o mesmo `localStorage` (o executor não isola o ambiente entre eles): a dica do papel
    // ("convidado") que uma leitura de `/me` deixa aqui não pode chegar ao arquivo seguinte.
    localStorage.clear();
  });

  const service = () => TestBed.inject(AuthService);
  const session = () => TestBed.inject(SessionState);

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

    const mark = () => TestBed.inject(SignOutMark);

    describe('with two tabs', () => {
      /** Outra aba do mesmo navegador: serviços próprios, o mesmo armazenamento e o mesmo servidor. */
      function otherTab() {
        const tab = createEnvironmentInjector(
          [SessionState, SignOutMark, AuthService],
          TestBed.inject(EnvironmentInjector),
        );
        return {
          auth: tab.get(AuthService),
          session: tab.get(SessionState),
          close: () => tab.destroy(),
        };
      }

      /** O bloqueio do navegador: um dono por vez, na ordem dos pedidos. */
      function installLock() {
        let tail: Promise<unknown> = Promise.resolve();
        const request = (_name: string, callback: () => Promise<unknown>) => {
          const run = tail.then(callback);
          tail = run.catch(() => undefined);
          return run;
        };
        Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
      }

      it('the other tab leaves as soon as it is told', async () => {
        const other = otherTab();
        try {
          other.session.setToken('other', 600);
          await leaveOffline();
          api.refresh.mockRejectedValue(networkProblem());
          await vi.waitFor(() => expect(other.auth.status()).toBe('anonymous'));
          expect(other.session.bearer()).toBeNull();
        } finally {
          other.close();
        }
      });

      it('a tab that was not told leaves at its next renewal, with no session renewed', async () => {
        api.login.mockResolvedValue(tokens('jwt'));
        await service().login('a@b.c', 'x');
        api.me.mockClear();
        mark().set();
        api.refresh.mockResolvedValue(tokens('only-to-leave'));

        expect(await service().renew()).toBe('unauthenticated');
        await vi.advanceTimersByTimeAsync(0);

        expectSignedOut();
        expect(TestBed.inject(Router).url).toContain('/entrar');
        expect(api.logout.mock.calls).toEqual([['only-to-leave']]);
      });

      it('a renewal in flight when the other tab leaves does not open the session', async () => {
        let answer!: (value: TokenResponse) => void;
        api.refresh.mockReturnValueOnce(
          new Promise<TokenResponse>((resolve) => (answer = resolve)),
        );
        const opening = service().init();
        await vi.advanceTimersByTimeAsync(0);
        mark().set();
        api.refresh.mockResolvedValue(tokens('only-to-leave'));
        answer(tokens('late'));
        await opening;
        await vi.advanceTimersByTimeAsync(0);
        expectSignedOut();
        expect(api.logout.mock.calls).toEqual([['only-to-leave']]);
      });

      it('only one of them asks the server', async () => {
        installLock();
        await leaveOffline();
        api.refresh.mockRejectedValueOnce(networkProblem());
        await reopen();
        const other = otherTab();
        try {
          api.refresh.mockClear();
          api.refresh.mockResolvedValue(tokens('only-to-leave'));
          window.dispatchEvent(new Event('online'));
          expect(
            await Promise.all([service().finishSignOut(), other.auth.finishSignOut()]),
          ).toEqual([true, true]);
          expect(api.refresh).toHaveBeenCalledTimes(1);
          expect(api.logout).toHaveBeenCalledTimes(1);
        } finally {
          other.close();
        }
      });

      it('a sign-in that got the lock first is never ended by the tab that was waiting', async () => {
        await leaveOffline();
        installLock();
        openPage();
        let signedIn!: () => void;
        void navigator.locks.request(
          'uniover-refresh',
          () => new Promise<void>((resolve) => (signedIn = resolve)),
        );
        await service().init();
        await vi.advanceTimersByTimeAsync(0);
        localStorage.removeItem('uniover.sign-out-pending');
        signedIn();
        await vi.advanceTimersByTimeAsync(0);
        expect(api.refresh).not.toHaveBeenCalled();
        expect(api.logout).not.toHaveBeenCalled();
      });

      it('a sign-in between the renewal and the sign-out keeps its session (browser without locks)', async () => {
        await leaveOffline();
        api.refresh.mockImplementation(() => {
          localStorage.removeItem('uniover.sign-out-pending');
          return Promise.resolve(tokens('only-to-leave'));
        });
        await reopen();
        expect(api.refresh).toHaveBeenCalledTimes(1);
        expect(api.logout).not.toHaveBeenCalled();
      });

      it('a late notice does not drop a tab that signed in again', async () => {
        await leaveOffline();
        mark().clear();
        await service().login('a@b.c', 'x');
        const other = new BroadcastChannel(SESSION_CHANNEL);
        const heard = new BroadcastChannel(SESSION_CHANNEL);
        const seen: unknown[] = [];
        heard.onmessage = (event) => seen.push(event.data);
        try {
          other.postMessage('signed-out');
          await vi.waitFor(() => expect(seen).toContain('signed-out'));
          expect(service().status()).toBe('authenticated');
        } finally {
          other.close();
          heard.close();
        }
      });
    });
  });
});
