import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, beforeEach, vi } from 'vitest';
import { SessionState } from '../session/session-state';
import { ApiProblem } from './api-problem';
import { AuthApi, TokenResponse } from './auth-api';
import { AuthService } from './auth.service';
import { DEVICE_KEYS } from './device-keys';
import { REFRESH_MARKER } from './refresh-marker';
import { StepUpService } from './step-up/step-up.service';

@Component({ template: '' })
export class Blank {}

export const ME = { id: 'u1', email: 'dono@exemplo.com', displayName: 'Dono' };
export const tokens = (name: string, expiresIn = 600): TokenResponse => ({
  accessToken: name,
  expiresIn,
});
export const problem = (status: number, kind = '', action: string | null = null) =>
  new ApiProblem(status, kind, 'x', null, action);

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('uniover-test', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('queue');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function dbPut(value: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve) => {
    const tx = db.transaction('queue', 'readwrite');
    tx.objectStore('queue').put(value, 'item');
    tx.oncomplete = () => resolve();
  });
  db.close();
}
export async function dbGet(): Promise<unknown> {
  const db = await openDb();
  const value = await new Promise((resolve) => {
    const request = db.transaction('queue').objectStore('queue').get('item');
    request.onsuccess = () => resolve(request.result);
  });
  db.close();
  return value;
}

/** The fakes and hooks of the `AuthService` specs; call it first inside the outer `describe`. */
export function setupAuthService() {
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
  /** What a test reads or changes outside the fakes. */
  const page = {
    /** The refresh mark: whether a renewal is still unconfirmed. */
    marked: false,
    /** The code of a screen that is still downloading; each test that uses it settles it. */
    slowScreen: undefined as unknown as Promise<typeof Blank>,
  };
  // A marca vive fora do TestBed: recriar o módulo equivale a recarregar a página, e a marca (no localStorage) sobrevive.
  const marker = {
    isSet: () => page.marked,
    isPending: () => page.marked,
    isProving: () => false,
    hasHistory: () => page.marked,
    prove: () => void (page.marked = true),
    set: () => void (page.marked = true),
    settle: () => void (page.marked = false),
    clear: () => void (page.marked = false),
  };

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    localStorage.clear();
    sessionStorage.clear();
    for (const fn of [...Object.values(api), ...Object.values(deviceKeys), stepUp.confirm])
      fn.mockReset();
    page.marked = false;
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
          { path: 'compras/convite', loadComponent: () => page.slowScreen },
          { path: 'lenta', loadComponent: () => page.slowScreen },
          { path: 'convite/lento', loadComponent: () => page.slowScreen },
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

  return { api, stepUp, deviceKeys, marker, page, openPage, service, session };
}
