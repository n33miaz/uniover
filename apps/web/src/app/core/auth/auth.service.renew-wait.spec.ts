import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import 'fake-indexeddb/auto';
import { SessionState } from '../session/session-state';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import { ApiProblem, networkProblem } from './api-problem';
import { AuthApi, TokenResponse } from './auth-api';
import { AUTH_CONFIG, AuthService } from './auth.service';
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
const problem = (status: number) => new ApiProblem(status, '', 'x', null, null);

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
          { path: 'tv', component: Blank },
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

  describe('a renewal the server holds without an answer', () => {
    const CHECKED = 'jwt-1';
    let answer!: (value: TokenResponse) => void;
    let refuse!: (reason: unknown) => void;

    beforeEach(async () => {
      api.refresh.mockResolvedValueOnce(tokens(CHECKED, 100));
      await service().init();
      api.refresh.mockReturnValue(
        new Promise<TokenResponse>((resolve, reject) => {
          answer = resolve;
          refuse = reject;
        }),
      );
    });

    const limit = () => TestBed.inject(AUTH_CONFIG).renewWaitMs;
    /** The token is over, so every call needs the renewal. */
    const expire = () => session().setToken(CHECKED, 0);
    /** What the caller got so far: nothing while it still waits. */
    function follow(run: Promise<unknown>) {
      const seen: { result?: unknown; error?: unknown } = {};
      run.then(
        (result) => (seen.result = result),
        (error: unknown) => (seen.error = error),
      );
      return seen;
    }

    it('stops the wait at the limit as "no answer", with one refresh sent, and a late answer still counts', async () => {
      expire();
      const call = vi.fn().mockResolvedValue('ok');
      const seen = follow(service().authorized(call));
      await vi.advanceTimersByTimeAsync(limit() - 1);
      expect(seen).toEqual({});
      await vi.advanceTimersByTimeAsync(1);
      expect(seen.error).toMatchObject({ status: 0 });
      expect(call).not.toHaveBeenCalled();

      // Every trigger there is: none of them sends a second one while the first is open.
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
      const again = follow(service().authorized(call));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(again.error).toMatchObject({ status: 0 });
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(api.refreshChallenge).not.toHaveBeenCalled();

      answer(tokens('jwt-late'));
      await vi.advanceTimersByTimeAsync(0);
      expect(service().status()).toBe('authenticated');
      expect(await service().authorized((token) => Promise.resolve(token))).toBe('jwt-late');
    });

    it('never ends the session: the quiet time runs, then it waits for confirmation where the person is', async () => {
      const router = TestBed.inject(Router);
      await router.navigateByUrl('/tv');
      const clear = vi.spyOn(session(), 'clear');
      expire();
      const seen = follow(service().authorized(vi.fn()));
      await vi.advanceTimersByTimeAsync(limit());
      expect(seen.error).toMatchObject({ status: 0 });
      expect(service().status()).toBe('authenticated');
      await vi.advanceTimersByTimeAsync(QUIET_DROP_MS - 1);
      expect(service().status()).toBe('authenticated');
      await vi.advanceTimersByTimeAsync(1);
      expect(service().status()).toBe('pending');
      expect(clear).not.toHaveBeenCalled();
      expect(router.url).toBe('/tv');
    });

    it('a cut that comes after the limit is tried again by itself', async () => {
      expire();
      follow(service().authorized(vi.fn()));
      await vi.advanceTimersByTimeAsync(limit());
      refuse(networkProblem());
      api.refresh.mockResolvedValue(tokens('jwt-2'));
      await vi.advanceTimersByTimeAsync(TestBed.inject(AUTH_CONFIG).lostResponseRetryMs);
      expect(session().bearer()).toBe('jwt-2');
    });

    it('a call refused with 401 stops waiting too, and keeps the token', async () => {
      const seen = follow(service().authorized(vi.fn().mockRejectedValue(problem(401))));
      await vi.advanceTimersByTimeAsync(limit());
      expect(seen.error).toMatchObject({ status: 0 });
      expect(session().bearer()).toBe(CHECKED);
    });

    it('uses the token that still lasts when the wait ends', async () => {
      session().setToken(CHECKED, limit() / 1_000 + 5);
      const seen = follow(service().authorized((token) => Promise.resolve(token)));
      await vi.advanceTimersByTimeAsync(limit());
      expect(seen.result).toBe(CHECKED);
    });

    it('a new token whose account read is held counts as renewed, with no quiet time left behind', async () => {
      openPage();
      api.me.mockReturnValue(new Promise(() => undefined));
      api.refresh.mockResolvedValue(tokens('jwt-2'));
      const seen = follow(service().renew());
      await vi.advanceTimersByTimeAsync(limit());
      expect(seen.result).toBe('renewed');
      await vi.advanceTimersByTimeAsync(QUIET_DROP_MS);
      expect(service().status()).toBe('authenticated');
    });

    it('the lock between tabs stays held until the request ends', async () => {
      let released = false;
      const request = vi.fn((_name: string, run: () => Promise<unknown>) =>
        run().finally(() => (released = true)),
      );
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
      expire();
      const seen = follow(service().authorized(vi.fn()));
      await vi.advanceTimersByTimeAsync(limit());
      expect(seen.error).toMatchObject({ status: 0 });
      expect(released).toBe(false);
      answer(tokens('jwt-late'));
      await vi.advanceTimersByTimeAsync(0);
      expect(released).toBe(true);
      expect(request).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['the request to leave', () => api.logout.mockReturnValue(new Promise(() => undefined))],
      ['the renewal that leaving needs', () => expire()],
    ])('leaving clears the screen when %s is held, and finishes later', async (_label, hold) => {
      hold();
      const seen = follow(service().logout());
      await vi.advanceTimersByTimeAsync(TestBed.inject(AUTH_CONFIG).logoutWaitMs);
      expect(seen.result).toBe(false);
      expect(service().status()).toBe('anonymous');
      expect(session().bearer()).toBeNull();
      expect(TestBed.inject(Router).url).toBe('/entrar');
      expect(TestBed.inject(SignOutMark).isSet()).toBe(true);

      openPage();
      api.refresh.mockResolvedValue(tokens('only-to-leave'));
      api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });
      api.logout.mockResolvedValue(undefined);
      await service().init();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.logout).toHaveBeenLastCalledWith('only-to-leave');
      expect(TestBed.inject(SignOutMark).isSet()).toBe(false);
      expect(service().status()).toBe('anonymous');
    });
  });
});
