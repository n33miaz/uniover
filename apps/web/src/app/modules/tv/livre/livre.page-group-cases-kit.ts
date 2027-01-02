import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { SessionState } from '../../../core/session/session-state';
import { ClockService } from '../../../core/time/clock.service';
import { TvApi } from '../data/tv-api';
import { makeShortcut } from '../tv-test-kit';
import { TvLivreApi } from './data/livre-api';
import { DEFAULT_LIVRE_CONFIG, TvLivreView } from './data/livre-types';
import { LIVRE_PHOTO_REDUCER } from './data/photo-fit';
import { LivrePage } from './livre.page';

const APPS = [
  { package: 'com.exemplo.alfa', factory: false, disabled: false },
  { package: 'com.exemplo.beta', factory: false, disabled: false },
  { package: 'com.exemplo.gama', factory: false, disabled: false },
  { package: 'com.exemplo.fabrica', factory: true, disabled: false },
];

export function view(overrides: Partial<TvLivreView> = {}): TvLivreView {
  return {
    available: true,
    supported: true,
    installed: true,
    version: null,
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

/** Registers the fakes and hooks of a LivrePage suite; call it inside a `describe`. */
export function setupLivrePage() {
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
  const tvApi = { shortcuts: vi.fn(), sendKey: vi.fn() };
  const reducer = vi.fn();
  let fixture: ComponentFixture<LivrePage>;
  let el: HTMLElement;

  beforeEach(() => {
    for (const fn of [...Object.values(api), tvApi.shortcuts, tvApi.sendKey, reducer])
      fn.mockReset();
    api.get.mockResolvedValue(view());
    api.photo.mockResolvedValue(null);
    tvApi.shortcuts.mockResolvedValue([
      makeShortcut(1, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
      makeShortcut(2, { package: 'com.exemplo.beta', tvLabel: 'Beta' }),
      makeShortcut(3, { package: 'com.exemplo.gama', tvLabel: 'Gama' }),
      makeShortcut(4, { package: 'com.exemplo.fabrica', tvLabel: 'Fábrica' }),
    ]);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvLivreApi, useValue: api },
        { provide: TvApi, useValue: tvApi },
        { provide: LIVRE_PHOTO_REDUCER, useValue: reducer },
      ],
    });
    TestBed.inject(ClockService).now.set(new Date('2026-10-31T21:05:00'));
    TestBed.inject(SessionState).setUser({
      id: 'conta-dono',
      email: 'dono@exemplo.com',
      displayName: 'Dono',
      role: 'owner',
    });
  });

  afterEach(() => localStorage.clear());

  function create() {
    fixture = TestBed.createComponent(LivrePage);
    el = fixture.nativeElement as HTMLElement;
    return { fixture, el };
  }

  async function render() {
    create();
    await fixture.whenStable();
    TestBed.tick();
    await fixture.whenStable();
    return { fixture, el };
  }

  const q = <T extends HTMLElement>(selector: string) => el.querySelector<T>(selector)!;
  const qa = <T extends HTMLElement>(selector: string) =>
    Array.from(el.querySelectorAll<T>(selector));
  const tab = (label: string) =>
    qa<HTMLButtonElement>('[role="tab"]').find((t) => t.textContent?.trim() === label)!;
  const button = (label: string) =>
    qa<HTMLButtonElement>('button, label.ui-btn').find((b) => b.textContent?.trim() === label);

  async function open(label: string) {
    tab(label).click();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  async function change() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  return { api, tvApi, reducer, create, render, q, qa, tab, button, open, change };
}
