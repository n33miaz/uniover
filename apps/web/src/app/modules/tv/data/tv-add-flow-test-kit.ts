import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { createFakeTvStore, makeTv } from '../tv-test-kit';
import { AddFoundTv, TvAddApi } from './tv-add-api';
import { TvAddFlowState } from './tv-add-flow';
import { TvPrefs } from './tv-prefs';
import { TvStore } from './tv-store';

export const SAMSUNG: AddFoundTv = {
  id: 'n1',
  kind: 'samsung',
  name: 'Samsung UN50',
  controlled: true,
};
export const OTHER: AddFoundTv = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };
export const ANDROID: AddFoundTv = { id: 'n3', kind: 'android', name: 'TCL C7', controlled: true };

export const settle = async () => {
  for (let i = 0; i < 40; i++) await Promise.resolve();
};

export type AddFlowHarness = Awaited<ReturnType<typeof mountAddFlow>>;

/** Monta o fluxo com os dublês e devolve também os passos que os testes repetem. */
export async function mountAddFlow(found: AddFoundTv[] = [SAMSUNG, OTHER]) {
  const api = {
    pcs: vi.fn().mockResolvedValue([
      { slug: 'pc-off', name: 'pc-do-escritorio', online: false },
      { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
      { slug: 'agente-casa', name: 'pc-da-sala', online: true },
    ]),
    scan: vi.fn().mockResolvedValue({ status: 'ok', items: found }),
    create: vi.fn().mockResolvedValue({ id: 'nova' }),
    pair: vi.fn().mockResolvedValue(undefined),
    cancelPair: vi.fn().mockResolvedValue(undefined),
    permissionNeeded: vi.fn().mockResolvedValue(true),
    notPaired: vi.fn().mockResolvedValue(false),
    select: vi.fn().mockResolvedValue('ok'),
  };
  const leases = {
    hold: vi.fn().mockResolvedValue({ lost: signal(false).asReadonly(), release: vi.fn() }),
  };
  const permission = {
    ask: vi.fn().mockResolvedValue('asked'),
    stillPending: vi.fn().mockResolvedValue(true),
    waitForGrant: vi.fn().mockResolvedValue(true),
  };
  const prefs = { set: vi.fn() };
  const store = createFakeTvStore();
  store.tvs.set([makeTv('casa', { isDefault: true })]);
  TestBed.configureTestingModule({
    providers: [
      TvAddFlowState,
      { provide: TvAddApi, useValue: api },
      { provide: TvPermissionService, useValue: permission },
      { provide: TvPrefs, useValue: prefs },
      { provide: TvStore, useValue: store },
      { provide: TvPromptLease, useValue: leases },
      { provide: WAIT_FOR_PAINT, useValue: () => Promise.resolve() },
    ],
  });
  const flow = TestBed.inject(TvAddFlowState);
  await flow.loadPcs();

  /** A releitura da lista traz a TV nova. */
  const listNewTv = () =>
    store.refreshTvs.mockImplementation(async () => {
      store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('nova')]);
    });

  /** A espera como a do serviço, em poucas leituras: aceita quando `stillNeeded` diz que não espera mais. */
  const pollTimes = (times: number) =>
    permission.waitForGrant.mockImplementation(async (stillNeeded: () => Promise<boolean>) => {
      for (let i = 0; i < times; i++) if (!(await stillNeeded())) return true;
      return false;
    });

  /** Toca na TV achada (a primeira) e, se o PC precisa deixar outra, diz que sim. */
  const pick = async (tv = flow.found()[0]) => {
    await flow.choose(tv);
    if (flow.step() === 'swap') await flow.accept();
  };

  /** Como `toAccept`, mas até o fim da espera (com `pollTimes`). */
  const acceptAll = async () => {
    await flow.scan();
    await pick();
  };

  /** Procura com o PC em uso e toca na primeira TV achada. */
  const toAccept = async () => {
    await flow.scan();
    void pick();
    await settle();
  };

  return { api, permission, prefs, store, flow, listNewTv, pollTimes, pick, acceptAll, toAccept };
}
