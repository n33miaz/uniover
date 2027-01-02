import { Provider, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { ClimateAvailability } from '../../core/modules/climate-availability';
import { modulePrefsStorageKey } from '../../core/modules/module-prefs';
import { ModuleRegistry } from '../../core/modules/module-registry';
import { PcAvailability, PcStatus } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomeStatus, HomeStatusPort } from '../../core/status/home-status.port';
import { HomePage } from './home-page';

export const ACCOUNT = 'conta-teste';

const UNKNOWN: HomeStatus = {
  userName: null,
  agent: 'unknown',
  watcher: 'unknown',
  serviceDown: false,
  agentLinked: null,
};

/** The home over doubles of what it reads: the account is an owner with a PC, unless the test says otherwise. */
export function homeKit(providers: Provider[] = []) {
  const status = signal<HomeStatus>(UNKNOWN);
  const pcStatus = signal<PcStatus | null>(null);
  const setPc = (available: boolean | null) =>
    pcStatus.set(
      available === null
        ? null
        : { available, online: available, apps: [], capabilities: [], volume: null },
    );
  setPc(true);
  const refresh = vi.fn(() => Promise.resolve(true));
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      {
        provide: HomeStatusPort,
        useValue: { status, loading: signal(false), watch: () => () => undefined },
      },
      {
        provide: PcAvailability,
        useValue: { status: pcStatus, refresh },
      },
      {
        provide: ClimateAvailability,
        useValue: { available: signal(false), ask: () => Promise.resolve() },
      },
      ...providers,
    ],
  });
  const signIn = (role: 'owner' | 'guest' = 'owner', permissions?: string[]) =>
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'pessoa@exemplo.com',
      displayName: 'Pessoa',
      role,
      permissions,
    });
  signIn();

  const open = async () => {
    const fixture = TestBed.createComponent(HomePage);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const settled = async () => {
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const icon = (id: string) =>
      el.querySelector<HTMLButtonElement>(`app-home-module-bar [data-id="${id}"] button`)!;
    return {
      fixture,
      el,
      settled,
      icon,
      current: () => el.querySelector<HTMLElement>('article.card.current')?.dataset['module'],
      marked: () =>
        el
          .querySelector('app-home-module-bar [aria-current="true"]')
          ?.closest('[data-id]')
          ?.getAttribute('data-id'),
      order: () =>
        Array.from(el.querySelectorAll('app-home-module-bar [data-id]')).map((item) =>
          item.getAttribute('data-id'),
        ),
      cards: () =>
        Array.from(el.querySelectorAll<HTMLElement>('article.card')).map(
          (card) => card.dataset['module'],
        ),
      tap: async (id: string) => {
        icon(id).click();
        await settled();
      },
    };
  };
  return { status, setPc, refresh, signIn, open };
}

/** The saved choice of the account: every module of the catalogue, shown or not. */
export function saveModules(shown: (id: string) => boolean): void {
  localStorage.setItem(
    modulePrefsStorageKey(ACCOUNT),
    JSON.stringify(
      TestBed.inject(ModuleRegistry).modules.map((module) => ({
        id: module.id,
        size: module.defaultSize,
        enabled: shown(module.id),
      })),
    ),
  );
}

export const pointer = (type: string, x: number, y = 0, extra: PointerEventInit = {}) =>
  new PointerEvent(type, {
    pointerId: 1,
    pointerType: 'touch',
    isPrimary: true,
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
