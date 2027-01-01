import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { SessionState } from '../../../../core/session/session-state';
import { TvApi } from '../../data/tv-api';
import { makeShortcut } from '../../tv-test-kit';
import { TvLivreApi } from './livre-api';
import { TvLivreStore } from './livre-store';
import { LIVRE_PHOTO_REDUCER, PhotoFit } from './photo-fit';
import { DEFAULT_LIVRE_CONFIG, TvLivreView } from './livre-types';

const APPS = [
  { package: 'com.exemplo.alfa', factory: false, disabled: false },
  { package: 'com.exemplo.beta', factory: false, disabled: false },
  { package: 'com.exemplo.fabrica', factory: true, disabled: false },
];

export function view(overrides: Partial<TvLivreView> = {}): TvLivreView {
  return {
    available: true,
    supported: true,
    installed: true,
    version: '1.0.0',
    publishedVersion: null,
    isHome: false,
    factoryLauncher: null,
    disabledPackages: [],
    apps: APPS,
    stateAt: '2026-10-31T12:00:00Z',
    config: DEFAULT_LIVRE_CONFIG,
    hasPhoto: false,
    revision: 0,
    extended: false,
    launcherLevel: null,
    applyDeferred: false,
    notice: null,
    ...overrides,
  };
}

export function failure(status: number, extra: Record<string, unknown> = {}) {
  return new HttpErrorResponse({
    status,
    error: { type: 'https://uniover.app/problems/command-failed', status, ...extra },
  });
}

/** Deixa as promessas pendentes (e o efeito do store) andarem. */
export async function settle() {
  await new Promise((resolve) => setTimeout(resolve));
  TestBed.tick();
}

export function makeLivreFakes() {
  const api = {
    get: vi.fn(),
    refresh: vi.fn(),
    saveConfig: vi.fn(),
    apply: vi.fn(),
    install: vi.fn(),
    setHome: vi.fn(),
    restore: vi.fn(),
    sleep: vi.fn(),
    putPhoto: vi.fn(),
    photo: vi.fn(),
    deletePhoto: vi.fn(),
  };
  const tvApi = { shortcuts: vi.fn(), presence: vi.fn(), state: vi.fn() };
  const reducer = vi.fn<(file: Blob) => Promise<PhotoFit<Blob>>>();
  return { api, tvApi, reducer };
}

/** Zera os dublês, monta o TestBed com o dono conectado e devolve o store. */
export function createLivreStore({ api, tvApi, reducer }: ReturnType<typeof makeLivreFakes>) {
  for (const fn of [...Object.values(api), tvApi.shortcuts, tvApi.presence, tvApi.state, reducer])
    fn.mockReset();
  tvApi.presence.mockResolvedValue(undefined);
  api.get.mockResolvedValue(view());
  api.photo.mockResolvedValue(null);
  tvApi.shortcuts.mockResolvedValue([
    makeShortcut(1, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
  ]);
  TestBed.configureTestingModule({
    providers: [
      { provide: TvLivreApi, useValue: api },
      { provide: TvApi, useValue: tvApi },
      { provide: LIVRE_PHOTO_REDUCER, useValue: reducer },
    ],
  });
  TestBed.inject(SessionState).setUser({
    id: 'conta-dono',
    email: 'dono@exemplo.com',
    displayName: 'Dono',
    role: 'owner',
  });
  return TestBed.inject(TvLivreStore);
}
