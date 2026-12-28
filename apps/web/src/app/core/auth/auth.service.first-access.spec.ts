import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import 'fake-indexeddb/auto';
import { SessionState } from '../session/session-state';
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
});
