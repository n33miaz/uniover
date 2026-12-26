import { Component, EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import 'fake-indexeddb/auto';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { MODULE_PREFS_KEY } from '../modules/module-prefs';
import { ERASE_MARK_KEY } from '../session/device-data';
import { SessionNotice } from '../session/session-notice';
import { SessionState } from '../session/session-state';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import { ApiProblem, networkProblem } from './api-problem';
import { AuthApi, TokenResponse } from './auth-api';
import { AUTH_CONFIG, AuthService, SESSION_CHANNEL } from './auth.service';
import { DEVICE_KEYS, WebCryptoDeviceKeys } from './device-keys';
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
const problem = (status: number, kind = '', action: string | null = null) =>
  new ApiProblem(status, kind, 'x', null, action);
const stepUpProblem = () => new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'a.b');

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('uniover-test', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('queue');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function dbPut(value: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve) => {
    const tx = db.transaction('queue', 'readwrite');
    tx.objectStore('queue').put(value, 'item');
    tx.oncomplete = () => resolve();
  });
  db.close();
}
async function dbGet(): Promise<unknown> {
  const db = await openDb();
  const value = await new Promise((resolve) => {
    const request = db.transaction('queue').objectStore('queue').get('item');
    request.onsuccess = () => resolve(request.result);
  });
  db.close();
  return value;
}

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
  /** The code of a screen that is still downloading; each test that uses it settles it. */
  let slowScreen: Promise<typeof Blank>;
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
          { path: 'convite', component: Blank },
          { path: 'recuperar-senha', component: Blank },
          { path: 'redefinir-senha', component: Blank },
          { path: 'conectar', component: Blank },
          { path: 'conhecer', component: Blank },
          { path: 'instalar', component: Blank },
          { path: 'compras/convite', loadComponent: () => slowScreen },
          { path: 'lenta', loadComponent: () => slowScreen },
          { path: 'convite/lento', loadComponent: () => slowScreen },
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

  describe('a refresh whose response was lost (the iPhone suspends the page mid-renewal)', () => {
    const CHALLENGE = { challenge: 'id1.nonce1', familyId: 'f'.repeat(32), expiresIn: 120 };
    const MESSAGE = `uniover-refresh-recovery|v1|${'f'.repeat(32)}|id1|nonce1`;

    beforeEach(() => {
      deviceKeys.hasKey.mockResolvedValue(true);
      deviceKeys.sign.mockResolvedValue('assinatura');
    });

    /** O refresh que se perde: o servidor girou, a resposta não voltou. */
    async function loseTheResponse(): Promise<void> {
      api.refresh.mockRejectedValueOnce(networkProblem());
      await service().init();
      expect(service().status()).toBe('pending');
      expect(marked).toBe(true);
      expect(api.refresh).toHaveBeenCalledTimes(1);
    }

    it('does not touch the server again before the 3 s tolerance, then recovers once: challenge, signature, refresh with the proof', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));

      await vi.advanceTimersByTimeAsync(5_999);
      expect(api.refreshChallenge).not.toHaveBeenCalled();
      expect(api.refresh).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(deviceKeys.sign).toHaveBeenCalledWith(MESSAGE);
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(api.refresh).toHaveBeenLastCalledWith({
        challenge: 'id1.nonce1',
        proof: 'assinatura',
      });
      expect(service().status()).toBe('authenticated');
      expect(marked).toBe(false);
    });

    it('never sends the old cookie as a plain refresh again: later attempts also go through the challenge', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockRejectedValue(networkProblem());

      // A repetição rápida (6 s) e depois o intervalo do estado "a confirmar" (30 s): ambas só pedem o desafio.
      await vi.advanceTimersByTimeAsync(6_000);
      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(api.refreshChallenge.mock.calls.length).toBeGreaterThanOrEqual(2);

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(marked).toBe(true);
      expect(service().status()).toBe('pending');
    });

    it('does not loop: a failing recovery makes one attempt per scheduled retry', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockRejectedValue(networkProblem());

      await vi.advanceTimersByTimeAsync(6_000);
      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      // The pauses grow with each failure, up to the ceiling.
      for (const [index, pause] of [2_000, 4_000, 8_000, 15_000, 15_000].entries()) {
        await vi.advanceTimersByTimeAsync(pause - 1);
        expect(api.refreshChallenge).toHaveBeenCalledTimes(index + 1);
        await vi.advanceTimersByTimeAsync(1);
        expect(api.refreshChallenge).toHaveBeenCalledTimes(index + 2);
      }
    });

    it('a page the browser discarded and reloaded still recovers: the mark survives the reload', async () => {
      await loseTheResponse();
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'entrar', component: Blank }]),
          { provide: AuthApi, useValue: api },
          { provide: StepUpService, useValue: stepUp },
          { provide: DEVICE_KEYS, useValue: deviceKeys },
          { provide: REFRESH_MARKER, useValue: marker },
        ],
      });
      api.refresh.mockClear();
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));

      await service().init();

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(api.refresh).toHaveBeenCalledWith({ challenge: 'id1.nonce1', proof: 'assinatura' });
      expect(service().status()).toBe('authenticated');
    });

    it('when the server says the token never rotated, a plain refresh is enough', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });
      api.refresh.mockResolvedValue(tokens('jwt-1'));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(deviceKeys.sign).not.toHaveBeenCalled();
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(api.refresh).toHaveBeenLastCalledWith();
      expect(service().status()).toBe('authenticated');
      expect(marked).toBe(false);
    });

    it('a 401 on the challenge ends the session and clears the mark', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockRejectedValue(problem(401));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(service().status()).toBe('anonymous');
      expect(marked).toBe(false);
    });

    it('a 401 on the proof ends the session and clears the mark (no retry)', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockRejectedValue(problem(401));

      await vi.advanceTimersByTimeAsync(6_000);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(service().status()).toBe('anonymous');
      expect(marked).toBe(false);
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
    });

    it('a 409 on the recovery keeps the mark and leaves the retry to the pending schedule', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockRejectedValue(problem(409, 'refresh-conflict'));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(marked).toBe(true);
      expect(service().status()).toBe('pending');
    });

    it('without a key on the device there is no recovery: the strict plain refresh is the only way', async () => {
      deviceKeys.hasKey.mockResolvedValue(false);
      await loseTheResponse();
      api.refresh.mockResolvedValue(tokens('jwt-1'));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refreshChallenge).not.toHaveBeenCalled();
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(service().status()).toBe('authenticated');
      expect(marked).toBe(false);
    });

    it('when it cannot sign, it asks for a plain refresh instead of sending a proof it does not have', async () => {
      await loseTheResponse();
      deviceKeys.sign.mockResolvedValue(null);
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockRejectedValue(problem(401));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refresh).toHaveBeenLastCalledWith(undefined);
    });

    it('when the key store fails on resume it keeps the session and never replays the cookie; the next attempt recovers', async () => {
      await loseTheResponse();
      const lost = () => Promise.reject(new Error('Connection to Indexed Database server lost'));
      const broken = new WebCryptoDeviceKeys({ read: lost, write: lost });
      deviceKeys.hasKey.mockImplementation(() => broken.hasKey());
      deviceKeys.sign.mockImplementation((message: string) => broken.sign(message));
      api.refreshChallenge.mockResolvedValue(CHALLENGE);

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(marked).toBe(true);
      expect(service().status()).toBe('pending');

      deviceKeys.hasKey.mockResolvedValue(true);
      deviceKeys.sign.mockResolvedValue('assinatura');
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));
      await vi.advanceTimersByTimeAsync(30_000);

      expect(api.refresh).toHaveBeenLastCalledWith({
        challenge: 'id1.nonce1',
        proof: 'assinatura',
      });
      expect(service().status()).toBe('authenticated');
    });

    it('when the key store fails but the token never rotated, a plain refresh is still enough', async () => {
      await loseTheResponse();
      deviceKeys.hasKey.mockRejectedValue(new Error('no store'));
      api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });
      api.refresh.mockResolvedValue(tokens('jwt-1'));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(service().status()).toBe('authenticated');
    });

    it('a challenge that expired while the page was suspended is asked again at once, and only once', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockResolvedValueOnce(CHALLENGE);
      api.refreshChallenge.mockResolvedValue({ ...CHALLENGE, challenge: 'id2.nonce2' });
      api.refresh.mockRejectedValueOnce(problem(409, 'refresh-conflict'));
      api.refresh.mockResolvedValueOnce(tokens('jwt-recovered', 10_000));

      await vi.advanceTimersByTimeAsync(6_000);

      expect(api.refresh).toHaveBeenLastCalledWith({
        challenge: 'id2.nonce2',
        proof: 'assinatura',
      });
      expect(service().status()).toBe('authenticated');

      marked = true;
      api.refreshChallenge.mockClear();
      api.refresh.mockRejectedValue(problem(409, 'refresh-conflict'));
      expect(await service().renew()).toBe('unavailable');
      expect(api.refreshChallenge).toHaveBeenCalledTimes(2);
    });

    it('a page suspended between a 409 and its retry asks before showing the cookie again', async () => {
      api.refresh.mockRejectedValueOnce(problem(409, 'refresh-conflict'));
      api.refreshChallenge.mockResolvedValue(CHALLENGE);
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));

      const done = service().init();
      await vi.advanceTimersByTimeAsync(250);
      await done;

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(api.refresh).toHaveBeenLastCalledWith({
        challenge: 'id1.nonce1',
        proof: 'assinatura',
      });
      expect(service().status()).toBe('authenticated');
    });

    it('concurrent renewals during the recovery share one challenge', async () => {
      await loseTheResponse();
      api.refreshChallenge.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return CHALLENGE;
      });
      api.refresh.mockResolvedValue(tokens('jwt-recovered'));

      const a = service().renew();
      const b = service().renew();
      await vi.advanceTimersByTimeAsync(200);

      expect(await a).toBe('renewed');
      expect(await b).toBe('renewed');
      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
    });

    it('a plain refresh that works leaves no mark behind, and sign-in and sign-out clear a stale one', async () => {
      api.refresh.mockResolvedValue(tokens('jwt-1'));
      await service().init();
      expect(marked).toBe(false);

      marked = true;
      await service().signInWithTokens(tokens('jwt-2'));
      expect(marked).toBe(false);

      marked = true;
      await service().logout();
      expect(marked).toBe(false);
    });

    it('a server error (5xx) also keeps the mark: the rotation may have happened before the failure', async () => {
      api.refresh.mockRejectedValueOnce(problem(503));
      await service().init();

      expect(marked).toBe(true);
      expect(service().status()).toBe('pending');
    });

    it('a rate limit (429) keeps the mark too, and the next attempt asks for a challenge, not a replay of the cookie', async () => {
      api.refresh.mockRejectedValueOnce(problem(429, 'rate-limited'));
      await service().init();
      api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });
      api.refresh.mockResolvedValue(tokens('jwt-1'));

      await vi.advanceTimersByTimeAsync(30_000);

      expect(api.refreshChallenge).toHaveBeenCalledTimes(1);
      expect(service().status()).toBe('authenticated');
    });
  });

  describe('the band of a session waiting for the server', () => {
    /** The app opens on a device that knows an account and the server stays away for this long. */
    const openWithoutServer = async (awayMs: number) => {
      localStorage.setItem('uniover.account-id', 'u1');
      openPage();
      api.refresh.mockRejectedValue(networkProblem());
      const band = TestBed.createComponent(SessionNotice);
      const shown = () => {
        band.detectChanges();
        return (band.nativeElement as HTMLElement).querySelector('.notice');
      };
      shown();
      await service().init();
      shown();
      await vi.advanceTimersByTimeAsync(awayMs);
      return shown;
    };

    it.each([
      ['30 seconds', 30_000],
      ['4 minutes', 240_000],
      ['20 minutes', 1_200_000],
    ])(
      'leaves by itself, with no touch, within 15 s of the server coming back after %s',
      async (_label, awayMs) => {
        const shown = await openWithoutServer(awayMs);
        expect(shown()).not.toBeNull();
        // Só a repetição da própria sessão conta aqui: nenhum outro pedido avisa que o servidor voltou.
        api.refresh.mockResolvedValue(tokens('jwt'));
        await vi.advanceTimersByTimeAsync(15_000);
        expect(service().status()).toBe('authenticated');
        expect(shown()).toBeNull();
      },
    );

    it('leaves at once when anything else hears the server first', async () => {
      const shown = await openWithoutServer(240_000);
      const connectivity = TestBed.inject(ConnectivityService);
      connectivity.serverState.set('waking');
      TestBed.tick();
      expect(shown()).not.toBeNull();
      api.refresh.mockResolvedValue(tokens('jwt'));
      connectivity.reportRequestSuccess();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      expect(shown()).toBeNull();
    });

    it('says in a few calm words that the app tries again by itself', async () => {
      const shown = await openWithoutServer(30_000);
      expect(shown()?.textContent?.trim()).toBe(
        'Sem resposta do servidor. O app tenta de novo sozinho.',
      );
    });
  });

  describe('while the server is replaced', () => {
    const connectivity = () => TestBed.inject(ConnectivityService);

    beforeEach(async () => {
      api.refresh.mockResolvedValueOnce(tokens('jwt-1', 100));
      await service().init();
      api.refresh.mockRejectedValue(problem(503));
      // The renewal leaves at 80 s, with 20 s of token left.
      await vi.advanceTimersByTimeAsync(80_000);
      expect(api.refresh).toHaveBeenCalledTimes(2);
    });

    it('a failed renewal is tried again by itself while the token is still good', async () => {
      api.refreshChallenge.mockResolvedValue({ challenge: null, familyId: null, expiresIn: 0 });
      api.refresh.mockResolvedValue(tokens('jwt-2'));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(session().bearer()).toBe('jwt-2');
    });

    it('the session stays confirmed for the quiet time, and only then waits for confirmation', async () => {
      session().setToken('jwt-1', 0);
      await vi.advanceTimersByTimeAsync(QUIET_DROP_MS - 1);
      expect(service().status()).toBe('authenticated');
      await vi.advanceTimersByTimeAsync(1);
      expect(service().status()).toBe('pending');
      expect(TestBed.inject(Router).url).not.toContain('entrar');
      api.refresh.mockResolvedValue(tokens('jwt-2'));
      await vi.advanceTimersByTimeAsync(15_000);
      expect(service().status()).toBe('authenticated');
    });

    it('renews at once when the server answers someone again', async () => {
      connectivity().serverState.set('waking');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(15_000);
      const before = api.refresh.mock.calls.length;
      api.refresh.mockResolvedValue(tokens('jwt-2'));
      connectivity().serverState.set('ok');
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refresh).toHaveBeenCalledTimes(before + 1);
      expect(session().bearer()).toBe('jwt-2');
    });

    it('a 401 with the renewal unanswered is "no answer", never "sign in again"', async () => {
      const call = vi.fn().mockRejectedValue(problem(401));
      session().setToken('jwt-1', 600);
      await expect(service().authorized(call)).rejects.toMatchObject({ status: 0 });
      expect(service().status()).toBe('authenticated');
    });

    it('a refused renewal still ends the session at once', async () => {
      api.refresh.mockRejectedValue(problem(401));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(service().status()).toBe('anonymous');
      expect(session().bearer()).toBeNull();
    });
  });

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

  describe('a refused retry of a session that could not be confirmed', () => {
    /** The server does not confirm the session on arrival; the next answer is a refusal. */
    async function arriveUnconfirmed() {
      api.refresh.mockRejectedValueOnce(problem(503)).mockRejectedValue(problem(401));
      await service().init();
      expect(service().status()).toBe('pending');
      return TestBed.inject(Router);
    }

    async function retryIsRefused() {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(api.refresh).toHaveBeenCalledTimes(2);
      expect(service().status()).toBe('anonymous');
    }

    it('a refused retry does not take a visitor away from the invitation screen', async () => {
      const router = await arriveUnconfirmed();
      await router.navigateByUrl('/convite');
      await retryIsRefused();
      expect(router.url).toBe('/convite');
    });

    it.each([
      '/recuperar-senha',
      '/redefinir-senha',
      '/conectar',
      '/conectar?tenho=1',
      '/conhecer',
      '/instalar',
    ])('keeps the visitor on %s', async (url) => {
      const router = await arriveUnconfirmed();
      await router.navigateByUrl(url);
      await retryIsRefused();
      expect(router.url).toBe(url);
    });

    it('still goes to sign-in from a screen that needs a session', async () => {
      const router = await arriveUnconfirmed();
      await router.navigateByUrl('/tv?codigo=BCDF-2345');
      await retryIsRefused();
      expect(router.url).toBe('/entrar?next=%2Ftv%3Fcodigo%3DBCDF-2345');
    });

    it('does not cancel the opening of a public screen that is still downloading', async () => {
      let arrive!: (screen: typeof Blank) => void;
      slowScreen = new Promise((resolve) => (arrive = resolve));
      const router = await arriveUnconfirmed();
      const opening = router.navigateByUrl('/convite/lento#segredo');
      await retryIsRefused();
      arrive(Blank);
      expect(await opening).toBe(true);
      expect(router.url).toBe('/convite/lento#segredo');
    });

    it('goes to sign-in when a screen that needs a session is opening from a public one', async () => {
      slowScreen = new Promise(() => undefined);
      const router = await arriveUnconfirmed();
      await router.navigateByUrl('/conectar');
      void router.navigateByUrl('/lenta');
      await retryIsRefused();
      expect(router.url).toBe('/entrar?next=%2Flenta');
    });

    it('never carries the fragment of a link to the sign-in address', async () => {
      slowScreen = new Promise(() => undefined);
      const router = await arriveUnconfirmed();
      void router.navigateByUrl('/compras/convite#segredo');
      await retryIsRefused();
      expect(router.url).toMatch(/^\/entrar/);
      expect(router.url).not.toContain('segredo');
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
      marked = true;
      await leaveOffline();
      expect(marked).toBe(false);

      // The sign-in cleared the old doubt; this one was born afterwards and has to outlive the sign-out.
      openPage();
      mark().clear();
      api.login.mockResolvedValue(tokens('jwt'));
      await service().login('a@b.c', 'x');
      marked = true;
      api.logout.mockRejectedValueOnce(networkProblem());
      await service().logout();
      expect(marked).toBe(true);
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

  describe('erasing what this device stores', () => {
    const OTHER = 'u2';
    const ownDb = 'uniover-training-u1';
    const otherDb = `uniover-training-${OTHER}`;
    const ownKey = 'uniover.home.widgets.v1.u1';

    function createDb(name: string): Promise<IDBDatabase> {
      return new Promise((resolve) => {
        const request = indexedDB.open(name, 1);
        request.onsuccess = () => resolve(request.result);
      });
    }
    const names = async () => (await indexedDB.databases()).map((db) => db.name);
    const token = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;

    beforeEach(async () => {
      for (const name of [ownDb, otherDb]) (await createDb(name)).close();
      localStorage.setItem(ownKey, '[]');
      api.login.mockResolvedValue(tokens(token('u1')));
      await service().login('a@b.c', 'x');
    });

    const leave = async () => {
      const done = service().logout({ eraseDeviceData: true });
      await vi.waitFor(() => expect(service().status()).toBe('anonymous'));
      return done;
    };

    it('erases the account that asked for it, after ending the session', async () => {
      const seen: unknown[] = [];
      api.logout.mockImplementation(async () => void seen.push(await names()));
      expect(await leave()).toBe(true);
      expect(seen[0]).toContain(ownDb);
      expect(await names()).not.toContain(ownDb);
      expect(await names()).toContain(otherDb);
      expect(localStorage.getItem(ownKey)).toBeNull();
      expect(TestBed.inject(Router).url).toBe('/entrar');
    });

    it('also erases without a connection, and the sign-out stays pending', async () => {
      api.logout.mockRejectedValue(networkProblem());
      expect(await leave()).toBe(false);
      expect(await names()).not.toContain(ownDb);
      expect(TestBed.inject(SignOutMark).isSet()).toBe(true);
    });

    it('finishes at the next opening what a closed page left behind', async () => {
      localStorage.setItem('uniover.sign-out-pending', '1');
      localStorage.setItem(ERASE_MARK_KEY, JSON.stringify([ownDb]));
      api.refresh.mockRejectedValue(problem(401));
      openPage();
      await service().init();
      await vi.waitFor(async () => expect(await names()).not.toContain(ownDb));
      await vi.waitFor(() => expect(localStorage.getItem(ERASE_MARK_KEY)).toBeNull());
    });

    it('signing in again keeps the data of that account', async () => {
      await service().logout();
      localStorage.setItem(ERASE_MARK_KEY, JSON.stringify([ownDb]));
      await service().login('a@b.c', 'x');
      await vi.waitFor(() => expect(localStorage.getItem(ERASE_MARK_KEY)).toBeNull());
      expect(await names()).toContain(ownDb);
    });

    it('another tab of the same account leaves too; a tab of another account stays', async () => {
      const tab = () =>
        createEnvironmentInjector(
          [SessionState, SignOutMark, AuthService],
          TestBed.inject(EnvironmentInjector),
        );
      const [same, different] = [tab(), tab()];
      try {
        same.get(SessionState).setToken(token('u1'), 600);
        different.get(SessionState).setToken(token(OTHER), 600);
        same.get(AuthService);
        different.get(AuthService);
        await leave();
        await vi.waitFor(() => expect(same.get(SessionState).status()).toBe('anonymous'));
        expect(different.get(SessionState).status()).toBe('authenticated');
      } finally {
        same.destroy();
        different.destroy();
      }
    });

    it.each([
      ['a sign-out without the choice', () => service().logout()],
      [
        'an expired session',
        () => {
          api.refresh.mockRejectedValue(problem(401));
          return service().renew();
        },
      ],
      [
        'a paused account',
        () => {
          api.refresh.mockRejectedValue(problem(401, 'guest-paused'));
          return service().renew();
        },
      ],
    ])('%s never erases', async (_label, end) => {
      await end();
      expect(service().status()).toBe('anonymous');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await names()).toContain(ownDb);
      expect(localStorage.getItem(ownKey)).toBe('[]');
      expect(localStorage.getItem(ERASE_MARK_KEY)).toBeNull();
    });
  });

  describe('name and first access', () => {
    const UNCONFIRMED = {
      ...ME,
      role: 'guest',
      displayNameConfirmed: false,
      permissions: ['module:tv', 'tv:control'],
    };

    it('keeps whether the name was chosen and the permissions the API reported', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      api.me.mockResolvedValue(UNCONFIRMED);
      await service().init();
      expect(session().needsWelcome()).toBe(true);
      expect(session().permissions()).toEqual(['module:tv', 'tv:control']);
    });

    it('saving the name sends the token, replaces the user and clears the pending question', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      api.me.mockResolvedValue(UNCONFIRMED);
      await service().init();
      api.updateMe.mockResolvedValue({
        ...UNCONFIRMED,
        displayName: 'Ana',
        displayNameConfirmed: true,
      });
      await service().updateDisplayName('Ana');
      expect(api.updateMe).toHaveBeenCalledWith('jwt', 'Ana');
      expect(service().user()?.displayName).toBe('Ana');
      expect(session().needsWelcome()).toBe(false);
    });

    it('lets the failure reach the caller and keeps the name and the question as they were', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      api.me.mockResolvedValue(UNCONFIRMED);
      await service().init();
      api.updateMe.mockRejectedValue(problem(400));
      await expect(service().updateDisplayName('')).rejects.toBeInstanceOf(ApiProblem);
      expect(service().user()?.displayName).toBe('Dono');
      expect(session().needsWelcome()).toBe(true);
    });

    it('never asks the passkey for the name (a plain write of the own profile)', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      await service().init();
      api.updateMe.mockRejectedValue(stepUpProblem());
      await expect(service().updateDisplayName('Ana')).rejects.toBeInstanceOf(ApiProblem);
      expect(stepUp.confirm).not.toHaveBeenCalled();
    });

    it('ensureUser reads the user again when the first read after sign-in failed', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      api.me.mockRejectedValueOnce(networkProblem());
      await service().init();
      expect(service().user()).toBeNull();
      api.me.mockResolvedValue(UNCONFIRMED);
      await service().ensureUser();
      expect(service().user()?.displayNameConfirmed).toBe(false);
    });

    it('ensureUser does not call the API when the user is already known or there is no session', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      await service().init();
      api.me.mockClear();
      await service().ensureUser();
      expect(api.me).not.toHaveBeenCalled();

      session().clear('anonymous');
      await service().ensureUser();
      expect(api.me).not.toHaveBeenCalled();
    });

    it('ensureUser swallows a second failure (a bad network never traps anyone)', async () => {
      api.refresh.mockResolvedValue(tokens('jwt'));
      api.me.mockRejectedValue(networkProblem());
      await service().init();
      await expect(service().ensureUser()).resolves.toBeUndefined();
      expect(service().user()).toBeNull();
    });

    it('ensureUser stops waiting for a slow /me and the read finishes in the background (no second request)', async () => {
      let answer!: (value: typeof ME) => void;
      api.refresh.mockResolvedValue(tokens('jwt'));
      api.me.mockReturnValue(new Promise<typeof ME>((resolve) => (answer = resolve)));
      const init = service().init();
      // O token chegou e a conta ainda não: a primeira confirmação desiste da conta no prazo dela (3 s).
      await vi.advanceTimersByTimeAsync(3_000);
      await init;
      expect(service().status()).toBe('authenticated');
      expect(service().user()).toBeNull();

      // O guarda de boas-vindas espera só a metade desse prazo e libera a tela, sem abrir uma segunda leitura.
      let released = false;
      const ensured = service()
        .ensureUser()
        .then(() => (released = true));
      await vi.advanceTimersByTimeAsync(1_499);
      expect(released).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await ensured;
      expect(released).toBe(true);
      expect(api.me).toHaveBeenCalledTimes(1);

      // A leitura que seguiu em voo entrega a conta quando chegar.
      answer(ME);
      await vi.advanceTimersByTimeAsync(0);
      expect(service().user()).toEqual(ME);
    });

    it('ensureUser returns as soon as the read in flight answers, before its limit', async () => {
      let answer!: (value: typeof ME) => void;
      api.refresh.mockResolvedValue(tokens('jwt'));
      api.me.mockReturnValue(new Promise<typeof ME>((resolve) => (answer = resolve)));
      const init = service().init();
      await vi.advanceTimersByTimeAsync(3_000);
      await init;
      const ensured = service().ensureUser();
      await vi.advanceTimersByTimeAsync(200);
      answer(ME);
      await ensured;
      expect(service().user()).toEqual(ME);
      expect(api.me).toHaveBeenCalledTimes(1);
    });

    it('builds the first-access address with a safe next, and without one for the home page or an unsafe path', () => {
      const router = TestBed.inject(Router);
      expect(router.serializeUrl(service().welcomeUrlTree('/tv?painel=apps'))).toBe(
        '/boas-vindas?next=%2Ftv%3Fpainel%3Dapps',
      );
      expect(router.serializeUrl(service().welcomeUrlTree('/'))).toBe('/boas-vindas');
      expect(router.serializeUrl(service().welcomeUrlTree('//evil.example'))).toBe('/boas-vindas');
      expect(router.serializeUrl(service().welcomeUrlTree('/boas-vindas'))).toBe('/boas-vindas');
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

  describe('authorized', () => {
    beforeEach(async () => {
      api.refresh.mockResolvedValue(tokens('jwt-1'));
      await service().init();
      api.refresh.mockReset();
    });

    it('sends the call with the current token', async () => {
      const call = vi.fn().mockResolvedValue('ok');
      expect(await service().authorized(call)).toBe('ok');
      expect(call).toHaveBeenCalledWith('jwt-1');
    });

    it('renews once on 401 and repeats once', async () => {
      api.refresh.mockResolvedValue(tokens('jwt-2'));
      const call = vi.fn().mockRejectedValueOnce(problem(401)).mockResolvedValueOnce('ok');
      expect(await service().authorized(call)).toBe('ok');
      expect(api.refresh).toHaveBeenCalledTimes(1);
      expect(call).toHaveBeenNthCalledWith(2, 'jwt-2');
    });

    it('does not loop when the repeated call is 401 again', async () => {
      api.refresh.mockResolvedValue(tokens('jwt-2'));
      const call = vi.fn().mockRejectedValue(problem(401));
      await expect(service().authorized(call)).rejects.toBeInstanceOf(ApiProblem);
      expect(call).toHaveBeenCalledTimes(2);
      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('concurrent 401s produce a single refresh', async () => {
      api.refresh.mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return tokens('jwt-2');
      });
      const make = () =>
        vi.fn(async (token: string) => {
          if (token === 'jwt-1') throw problem(401);
          return token;
        });
      const all = Promise.all([service().authorized(make()), service().authorized(make())]);
      await vi.advanceTimersByTimeAsync(100);
      expect(await all).toEqual(['jwt-2', 'jwt-2']);
      expect(api.refresh).toHaveBeenCalledTimes(1);
    });

    it('asks for the passkey on step-up and repeats once', async () => {
      stepUp.confirm.mockResolvedValue(true);
      const call = vi.fn().mockRejectedValueOnce(stepUpProblem()).mockResolvedValueOnce('ok');
      expect(await service().authorized(call)).toBe('ok');
      expect(stepUp.confirm).toHaveBeenCalledWith('a.b');
      expect(call).toHaveBeenCalledTimes(2);
    });

    it('does not repeat when the step-up is declined', async () => {
      stepUp.confirm.mockResolvedValue(false);
      const call = vi.fn().mockRejectedValue(stepUpProblem());
      await expect(service().authorized(call)).rejects.toBeInstanceOf(ApiProblem);
      expect(call).toHaveBeenCalledTimes(1);
    });

    it('rethrows the original 403 without repeating when the dialog chunk fails to load', async () => {
      const auth = service();
      // O pedaço do diálogo não carregou (sem rede ou cache antigo): o import() rejeita.
      vi.spyOn(
        auth as unknown as { importStepUp(): Promise<unknown> },
        'importStepUp',
      ).mockRejectedValue(new Error('ChunkLoadError'));
      const original = stepUpProblem();
      const call = vi.fn().mockRejectedValue(original);
      await expect(auth.authorized(call)).rejects.toBe(original);
      expect(call).toHaveBeenCalledTimes(1);
      expect(stepUp.confirm).not.toHaveBeenCalled();
    });

    it('does not enter a loop when the step-up is still required after confirming', async () => {
      stepUp.confirm.mockResolvedValue(true);
      const call = vi.fn().mockRejectedValue(stepUpProblem());
      await expect(service().authorized(call)).rejects.toBeInstanceOf(ApiProblem);
      expect(call).toHaveBeenCalledTimes(2);
      expect(stepUp.confirm).toHaveBeenCalledTimes(1);
    });

    it('does not start the step-up flow for a wrong password or a spent challenge (also 403)', async () => {
      const wrongPassword = vi.fn().mockRejectedValue(problem(403, 'invalid-password'));
      await expect(service().authorized(wrongPassword)).rejects.toBeInstanceOf(ApiProblem);
      const spent = vi.fn().mockRejectedValue(problem(403, 'step-up-failed'));
      await expect(service().authorized(spent)).rejects.toBeInstanceOf(ApiProblem);
      expect(stepUp.confirm).not.toHaveBeenCalled();
    });

    it('does not start the step-up flow when asked not to (calls made by the flow itself)', async () => {
      const call = vi.fn().mockRejectedValue(stepUpProblem());
      await expect(service().authorized(call, { stepUp: false })).rejects.toBeInstanceOf(
        ApiProblem,
      );
      expect(stepUp.confirm).not.toHaveBeenCalled();
    });

    it('renews before the call when the token is about to expire', async () => {
      vi.setSystemTime(Date.now() + 550_000);
      api.refresh.mockResolvedValue(tokens('jwt-2'));
      const call = vi.fn().mockResolvedValue('ok');
      await service().authorized(call);
      expect(call).toHaveBeenCalledWith('jwt-2');
    });
  });

  // As permissões vêm de `/me` e o servidor as reavalia a cada 30 s: a tela precisa se corrigir sozinha, sem recarregar,
  // com leituras raras (nunca polling curto) e nunca em tempestade.
  describe('account refresh (permissions follow the server)', () => {
    const POWER = ['module:tv', 'tv:control', 'tv:power'];
    const NO_POWER = ['module:tv', 'tv:control'];
    const guest = (permissions: string[]) => ({ ...ME, role: 'guest', permissions });
    const forbidden = () => problem(403, 'forbidden');

    beforeEach(async () => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      api.me.mockResolvedValue(guest(POWER));
      api.refresh.mockResolvedValue(tokens('jwt-1', 600));
      await service().init();
      api.me.mockClear();
    });

    afterEach(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    });

    const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    const comeBack = async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await advance(0);
    };
    /** Uma chamada que a API recusa por falta de acesso: o erro sobe, e a leitura da conta segue em segundo plano. */
    const denied = async () => {
      await expect(service().authorized(() => Promise.reject(forbidden()))).rejects.toBeInstanceOf(
        ApiProblem,
      );
      await advance(0);
    };

    describe('on renewal', () => {
      it('re-reads the account with the new token and the permissions follow', async () => {
        api.me.mockResolvedValue(guest(NO_POWER));
        api.refresh.mockResolvedValue(tokens('jwt-2', 600));
        await advance(481_000);
        expect(api.refresh).toHaveBeenCalledTimes(2);
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(api.me).toHaveBeenCalledWith('jwt-2');
        expect(session().permissions()).toEqual(NO_POWER);
      });

      it('a failed re-read keeps the last permissions and the session', async () => {
        api.me.mockRejectedValue(networkProblem());
        await advance(481_000);
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(service().status()).toBe('authenticated');
        expect(session().permissions()).toEqual(POWER);
      });

      it('does not make the renewal wait for the re-read (a user is already loaded)', async () => {
        api.me.mockReturnValue(new Promise(() => undefined));
        api.refresh.mockResolvedValue(tokens('jwt-2', 600));
        expect(await service().renew()).toBe('renewed');
      });
    });

    describe('on return to the tab', () => {
      it('does not read again within 30 s of the last read', async () => {
        await advance(29_000);
        await comeBack();
        expect(api.me).not.toHaveBeenCalled();
      });

      it('reads once after 30 s, the permissions follow and the ceiling restarts from that read', async () => {
        api.me.mockResolvedValue(guest(NO_POWER));
        await advance(30_000);
        await comeBack();
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(session().permissions()).toEqual(NO_POWER);

        await advance(20_000);
        await comeBack();
        expect(api.me).toHaveBeenCalledTimes(1);
        await advance(10_000);
        await comeBack();
        expect(api.me).toHaveBeenCalledTimes(2);
      });

      it('also reads on a page restored from the back-forward cache, but not on a plain pageshow', async () => {
        await advance(31_000);
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
        await advance(0);
        expect(api.me).not.toHaveBeenCalled();
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
        await advance(0);
        expect(api.me).toHaveBeenCalledTimes(1);
      });

      it('does nothing while the tab is hidden or when there is no session', async () => {
        await advance(31_000);
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
        await comeBack();
        expect(api.me).not.toHaveBeenCalled();

        Object.defineProperty(document, 'visibilityState', {
          value: 'visible',
          configurable: true,
        });
        session().clear('anonymous');
        await comeBack();
        expect(api.me).not.toHaveBeenCalled();
      });

      it('leaves the renewal to do the reading when the token is about to expire', async () => {
        api.me.mockResolvedValue(guest(NO_POWER));
        api.refresh.mockResolvedValue(tokens('jwt-2', 600));
        await advance(31_000);
        vi.setSystemTime(Date.now() + 520_000);
        await comeBack();
        expect(api.refresh).toHaveBeenCalledTimes(2);
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(session().permissions()).toEqual(NO_POWER);
      });

      it('a failed read keeps the permissions, and the failed try counts for the ceiling', async () => {
        api.me.mockRejectedValueOnce(networkProblem()).mockResolvedValue(guest(NO_POWER));
        await advance(31_000);
        await comeBack();
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(session().permissions()).toEqual(POWER);
        expect(service().status()).toBe('authenticated');

        await advance(10_000);
        await comeBack();
        expect(api.me).toHaveBeenCalledTimes(1);
        await advance(20_000);
        await comeBack();
        expect(api.me).toHaveBeenCalledTimes(2);
        expect(session().permissions()).toEqual(NO_POWER);
      });
    });

    describe('on a 403 of access', () => {
      it('re-reads the account once, the permissions follow and the call still fails', async () => {
        api.me.mockResolvedValue(guest(NO_POWER));
        await advance(6_000);
        await denied();
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(session().permissions()).toEqual(NO_POWER);
      });

      it('does not read when the last read was less than 5 s ago', async () => {
        await advance(4_000);
        await denied();
        expect(api.me).not.toHaveBeenCalled();
      });

      it('repeated 403s with an unchanged answer fall back to the 30 s ceiling (no storm)', async () => {
        await advance(6_000);
        await denied();
        expect(api.me).toHaveBeenCalledTimes(1);

        await denied();
        await denied();
        expect(api.me).toHaveBeenCalledTimes(1);
        await advance(10_000);
        await denied();
        expect(api.me).toHaveBeenCalledTimes(1);

        await advance(20_000);
        await denied();
        expect(api.me).toHaveBeenCalledTimes(2);
      });

      it('after a 403 whose read did bring a change, the next 403 can read again after 5 s', async () => {
        api.me.mockResolvedValueOnce(guest(NO_POWER)).mockResolvedValue(guest(['module:tv']));
        await advance(6_000);
        await denied();
        await advance(6_000);
        await denied();
        expect(api.me).toHaveBeenCalledTimes(2);
        expect(session().permissions()).toEqual(['module:tv']);
      });

      it('ignores the 403 of the passkey, of a wrong password and of other typed refusals, and any other error', async () => {
        await advance(6_000);
        stepUp.confirm.mockResolvedValue(false);
        for (const error of [
          stepUpProblem(),
          problem(403, 'invalid-password'),
          problem(403, 'step-up-failed'),
          problem(404, 'not-found'),
          problem(500),
          networkProblem(),
        ]) {
          await expect(service().authorized(() => Promise.reject(error))).rejects.toBeInstanceOf(
            ApiProblem,
          );
        }
        await advance(0);
        expect(api.me).not.toHaveBeenCalled();
      });

      it('never reads for the administrator, who already has everything', async () => {
        session().setUser({ ...ME, role: 'owner' });
        await advance(6_000);
        await denied();
        expect(api.me).not.toHaveBeenCalled();
      });

      it('does not trigger itself: a 403 on the read of the account itself is not read again', async () => {
        api.me.mockRejectedValue(forbidden());
        await advance(6_000);
        await denied();
        expect(api.me).toHaveBeenCalledTimes(1);
        // Leitura sem resposta útil também não é mudança: o próximo 403 espera o teto de 30 s.
        await advance(10_000);
        await denied();
        expect(api.me).toHaveBeenCalledTimes(1);
        await advance(30_000);
        await denied();
        // Uma leitura por 403 que passou do teto; as duas falharam com 403 e nenhuma gerou outra.
        expect(api.me).toHaveBeenCalledTimes(2);
      });

      it('a 401 on the read after a 403 follows the normal expired-session flow', async () => {
        const router = TestBed.inject(Router);
        await router.navigateByUrl('/tv');
        api.me.mockRejectedValue(problem(401));
        api.refresh.mockRejectedValue(problem(401));
        await advance(6_000);
        await denied();
        await advance(0);
        expect(service().status()).toBe('anonymous');
        expect(session().bearer()).toBeNull();
        expect(router.url).toBe('/entrar?next=%2Ftv');
      });
    });

    describe('every trigger goes through the same read', () => {
      it('simultaneous triggers share one read in flight', async () => {
        let answer!: (me: unknown) => void;
        api.me.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        await advance(31_000);
        const all = Promise.all([
          service().refreshUser('foreground'),
          service().refreshUser('forbidden'),
          service().refreshUser('renewal'),
          service().refreshUser('foreground'),
        ]);
        await advance(0);
        answer(guest(NO_POWER));
        await all;
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(session().permissions()).toEqual(NO_POWER);
      });

      it('an answer with the same permissions (new list, other order) changes nothing readers see', async () => {
        const permissions = session().permissions();
        const user = session().user();
        api.me.mockResolvedValue(guest([...POWER].reverse()));
        await advance(31_000);
        await comeBack();
        expect(api.me).toHaveBeenCalledTimes(1);
        expect(session().permissions()).toBe(permissions);
        expect(session().user()).toBe(user);
      });

      it('discards an answer that arrives after the session ended', async () => {
        let answer!: (me: unknown) => void;
        api.me.mockReturnValue(new Promise((resolve) => (answer = resolve)));
        await advance(31_000);
        const read = service().refreshUser('foreground');
        await advance(0);
        await service().logout();
        answer(guest(NO_POWER));
        await read;
        expect(service().user()).toBeNull();
        expect(service().status()).toBe('anonymous');
      });

      it('keeps the permissions in the browser storage only as the hint of the last session', async () => {
        await advance(31_000);
        await comeBack();
        const { 'uniover.account-permissions': hint, ...rest } = { ...localStorage };
        expect(hint).toContain('tv:power');
        expect(JSON.stringify(rest) + JSON.stringify({ ...sessionStorage })).not.toContain(
          'tv:power',
        );
      });
    });
  });
});
