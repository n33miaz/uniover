import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import 'fake-indexeddb/auto';
import { ApiProblem } from './api-problem';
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
const problem = (status: number, kind = '', action: string | null = null) =>
  new ApiProblem(status, kind, 'x', null, action);
const stepUpProblem = () => new ApiProblem(403, 'step-up-required', 'x', 'step_up_required', 'a.b');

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
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    // Os arquivos de teste dividem o mesmo `localStorage` (o executor não isola o ambiente entre eles): a dica do papel
    // ("convidado") que uma leitura de `/me` deixa aqui não pode chegar ao arquivo seguinte.
    localStorage.clear();
  });

  const service = () => TestBed.inject(AuthService);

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

    it('asks for the passkey for the target that the refusal names', async () => {
      stepUp.confirm.mockResolvedValue(true);
      const refusal = new ApiProblem(403, 'step-up-required', 'x', null, 'a.b', null, {}, 't1');
      const call = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValueOnce('ok');
      expect(await service().authorized(call)).toBe('ok');
      expect(stepUp.confirm).toHaveBeenCalledExactlyOnceWith('a.b', 't1');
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
});
