import { vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { signal } from '@angular/core';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { AddFoundTv, TvAddApi } from '../data/tv-add-api';
import { TvPrefs } from '../data/tv-prefs';
import { TvShareApi } from '../data/tv-share-api';
import { TvStore } from '../data/tv-store';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { TvAddFlow } from './tv-add-flow';

export const SAMSUNG: AddFoundTv = {
  id: 'n1',
  kind: 'samsung',
  name: 'Samsung UN50',
  controlled: true,
};
export const OTHER: AddFoundTv = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };
export const ANDROID: AddFoundTv = { id: 'n3', kind: 'android', name: 'TCL C7', controlled: true };
export const CONFIRM = 'Já aceitei';

export let api: {
  pcs: ReturnType<typeof vi.fn>;
  scan: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  pair: ReturnType<typeof vi.fn>;
  cancelPair: ReturnType<typeof vi.fn>;
  permissionNeeded: ReturnType<typeof vi.fn>;
  notPaired: ReturnType<typeof vi.fn>;
  select: ReturnType<typeof vi.fn>;
};
export let permission: {
  ask: ReturnType<typeof vi.fn>;
  stillPending: ReturnType<typeof vi.fn>;
  waitForGrant: ReturnType<typeof vi.fn>;
};
export let prefs: { set: ReturnType<typeof vi.fn> };
export let share: Record<'hasPeople' | 'people' | 'changeMembers', ReturnType<typeof vi.fn>>;
export let store: FakeTvStore;
export let fixture: ReturnType<typeof TestBed.createComponent<TvAddFlow>>;
export let root: HTMLElement;
export let finished: number;

export const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
  fixture.detectChanges();
};
export const text = () => root.textContent?.replace(/\s+/g, ' ') ?? '';
export const button = (label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.trim() === label,
  );
export const title = () => root.querySelector('.step-title')?.textContent?.trim();
export const screen = () => text().match(/Passo (\d) de 3/)?.[1];
export const cards = () => [...root.querySelectorAll<HTMLButtonElement>('.card')];
export const names = () => cards().map((card) => card.textContent?.trim());
export const who = () => root.querySelector<HTMLButtonElement>('button.who');
export const ways = () => [...root.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
export const way = (name: string) => ways().find((item) => item.textContent?.includes(name))!;
export const openWays = async () => {
  who()!.click();
  await settle();
  await fixture.whenStable();
};

export const resetTvAddFlow = () => {
  api = {
    pcs: vi.fn().mockResolvedValue([
      { slug: 'pc-off', name: 'pc-do-escritorio', online: false },
      { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
      { slug: 'agente-casa', name: 'pc-da-sala', online: true },
    ]),
    scan: vi.fn().mockResolvedValue({ status: 'ok', items: [SAMSUNG, OTHER] }),
    create: vi.fn().mockResolvedValue({ id: 'nova' }),
    pair: vi.fn().mockResolvedValue(undefined),
    cancelPair: vi.fn().mockResolvedValue(undefined),
    permissionNeeded: vi.fn().mockResolvedValue(true),
    notPaired: vi.fn().mockResolvedValue(false),
    select: vi.fn().mockResolvedValue('ok'),
  };
  permission = {
    ask: vi.fn().mockResolvedValue('asked'),
    stillPending: vi.fn().mockResolvedValue(true),
    waitForGrant: vi.fn().mockReturnValue(new Promise(() => undefined)),
  };
  prefs = { set: vi.fn() };
  share = {
    hasPeople: vi.fn().mockResolvedValue(false),
    people: vi
      .fn()
      .mockResolvedValue([{ id: 'b', name: 'Bruno', uses: false, paused: false, opensTv: true }]),
    changeMembers: vi.fn().mockResolvedValue(['b']),
  };
  store = createFakeTvStore();
  store.tvs.set([makeTv('casa', { isDefault: true })]);
};

export const mount = async (found?: AddFoundTv[], allowSeconds?: number, forTv?: string) => {
  if (found) api.scan.mockResolvedValue({ status: 'ok', items: found });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: TvAddApi, useValue: api },
      { provide: TvPermissionService, useValue: permission },
      { provide: TvPrefs, useValue: prefs },
      { provide: TvStore, useValue: store },
      { provide: TvShareApi, useValue: share },
      {
        provide: TvPromptLease,
        useValue: {
          hold: async () => ({ lost: signal(false).asReadonly(), release: () => undefined }),
        },
      },
      { provide: WAIT_FOR_PAINT, useValue: async () => fixture.detectChanges() },
    ],
  });
  fixture = TestBed.createComponent(TvAddFlow);
  if (allowSeconds !== undefined) fixture.componentRef.setInput('allowSeconds', allowSeconds);
  if (forTv !== undefined) fixture.componentRef.setInput('forTv', forTv);
  finished = 0;
  fixture.componentInstance.finished.subscribe(() => finished++);
  fixture.detectChanges();
  root = fixture.nativeElement;
  await settle();
};

/** Toca na TV achada (a primeira) e, se o PC precisa deixar outra, diz que sim. */
export const toAccept = async (at = 0) => {
  cards()[at].click();
  await settle();
  button('Trocar')?.click();
  await settle();
};
