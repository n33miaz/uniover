import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import 'fake-indexeddb/auto';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { SessionNotice } from '../session/session-notice';
import { SessionState } from '../session/session-state';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import { ApiProblem, networkProblem } from './api-problem';
import { AuthApi, TokenResponse } from './auth-api';
import { AuthService } from './auth.service';
import { DEVICE_KEYS } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';
import { StepUpService } from './step-up/step-up.service';

@Component({ template: '' })
class Blank {}

const ME = { id: 'u1', email: 'dono@exemplo.com', displayName: 'Dono' };
const tokens = (name: string, expiresIn = 600): TokenResponse => ({
  accessToken: name,
  expiresIn,
});
const problem = (status: number) => new ApiProblem(status, '', 'x', null, null);

describe('AuthService waiting for the server', () => {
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
    // Os arquivos de teste dividem o mesmo `localStorage`: nada daqui pode chegar ao arquivo seguinte.
    localStorage.clear();
  });

  const service = () => TestBed.inject(AuthService);
  const session = () => TestBed.inject(SessionState);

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
});
