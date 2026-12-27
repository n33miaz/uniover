import { Component, EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import 'fake-indexeddb/auto';
import { ERASE_MARK_KEY } from '../session/device-data';
import { SessionState } from '../session/session-state';
import { ApiProblem, networkProblem } from './api-problem';
import { AuthApi, TokenResponse } from './auth-api';
import { AuthService } from './auth.service';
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
const problem = (status: number, kind = '', action: string | null = null) =>
  new ApiProblem(status, kind, 'x', null, action);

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
    // Os arquivos de teste dividem o mesmo `localStorage` (o executor não isola o ambiente entre eles).
    localStorage.clear();
  });

  const service = () => TestBed.inject(AuthService);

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
});
