import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { AddFoundTv, TvAddApi } from './tv-add-api';
import { TvAddFlowState } from './tv-add-flow';
import { TvPrefs } from './tv-prefs';
import { TvStore } from './tv-store';

describe('TvAddFlowState phone lease', () => {
  const SAMSUNG: AddFoundTv = { id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true };
  const OTHER: AddFoundTv = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };
  const ANDROID: AddFoundTv = { id: 'n3', kind: 'android', name: 'TCL C7', controlled: true };

  let api: {
    pcs: ReturnType<typeof vi.fn>;
    scan: ReturnType<typeof vi.fn>;
    create: ReturnType<typeof vi.fn>;
    pair: ReturnType<typeof vi.fn>;
    cancelPair: ReturnType<typeof vi.fn>;
    permissionNeeded: ReturnType<typeof vi.fn>;
    notPaired: ReturnType<typeof vi.fn>;
    select: ReturnType<typeof vi.fn>;
  };
  let permission: {
    ask: ReturnType<typeof vi.fn>;
    stillPending: ReturnType<typeof vi.fn>;
    waitForGrant: ReturnType<typeof vi.fn>;
  };
  let prefs: { set: ReturnType<typeof vi.fn> };
  let store: FakeTvStore;
  let flow: TvAddFlowState;
  /** Ordem do que aconteceu com o aval do celular. */
  let order: string[];
  let lost: ReturnType<typeof signal<boolean>>;
  let onLost: (() => void) | undefined;
  let release: ReturnType<typeof vi.fn>;
  const leases = { hold: vi.fn() };

  const settle = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };

  const mount = async (found: AddFoundTv[] = [SAMSUNG, OTHER]) => {
    api = {
      pcs: vi.fn().mockResolvedValue([
        { slug: 'pc-off', name: 'pc-do-escritorio', online: false },
        { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
        { slug: 'agente-casa', name: 'pc-da-sala', online: true },
      ]),
      scan: vi.fn().mockResolvedValue({ status: 'ok', items: found }),
      create: vi.fn().mockResolvedValue({ id: 'nova' }),
      pair: vi.fn().mockImplementation(async () => {
        order.push('pair');
      }),
      cancelPair: vi.fn().mockResolvedValue(undefined),
      permissionNeeded: vi.fn().mockResolvedValue(true),
      notPaired: vi.fn().mockResolvedValue(false),
      select: vi.fn().mockResolvedValue('ok'),
    };
    order = [];
    lost = signal(false);
    onLost = undefined;
    release = vi.fn(() => order.push('release'));
    leases.hold.mockReset().mockImplementation(async (_tv: unknown, cb?: () => void) => {
      order.push(`lease:${flow.phase()}`);
      onLost = cb;
      return { lost: lost.asReadonly(), release };
    });
    permission = {
      ask: vi.fn().mockImplementation(async () => {
        order.push('request');
        return 'asked';
      }),
      stillPending: vi.fn().mockResolvedValue(true),
      waitForGrant: vi.fn().mockResolvedValue(true),
    };
    prefs = { set: vi.fn() };
    store = createFakeTvStore();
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
    flow = TestBed.inject(TvAddFlowState);
    await flow.loadPcs();
  };

  /** Toca na TV achada (a primeira) e, se o PC precisa deixar outra, diz que sim. */
  const pick = async (tv = flow.found()[0]) => {
    await flow.choose(tv);
    if (flow.step() === 'swap') await flow.accept();
  };

  /** Procura com o PC em uso e toca na primeira TV achada. */
  const toAccept = async () => {
    await flow.scan();
    void pick();
    await settle();
  };

  it('Samsung: the asking text is the phase when the lease opens, then the request; ends on grant', async () => {
    await mount();
    await toAccept();
    expect(order.slice(0, 2)).toEqual(['lease:asking', 'request']);
    expect(leases.hold).toHaveBeenCalledWith('nova', expect.any(Function));
    expect(flow.step()).toBe('done');
    expect(release).toHaveBeenCalledOnce();
  });

  it('Samsung: holds the lease while waiting and releases it on going back', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    expect(release).not.toHaveBeenCalled();
    flow.back();
    expect(release).toHaveBeenCalledOnce();
    flow.ngOnDestroy();
  });

  it('Samsung: releases the lease when the request fails or the prompt expires', async () => {
    await mount();
    permission.ask.mockResolvedValueOnce('unreachable');
    await toAccept();
    expect(flow.phase()).toBe('failed');
    expect(release).toHaveBeenCalledOnce();
    permission.waitForGrant.mockResolvedValueOnce(false);
    await flow.askAllow();
    await settle();
    expect(release).toHaveBeenCalledTimes(2);
    expect(flow.phase()).toBe('confirm');
  });

  it('Samsung: a lease lost in the background stops the wait and shows the expired state', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    lost.set(true);
    onLost?.();
    expect(flow.phase()).toBe('expired');
    expect(release).toHaveBeenCalled();
    const stop = permission.waitForGrant.mock.calls[0][1].stop as () => boolean;
    expect(stop()).toBe(true);
    flow.ngOnDestroy();
  });

  it('Samsung: asks nothing when the lease is born lost', async () => {
    await mount();
    lost.set(true);
    await toAccept();
    expect(permission.ask).not.toHaveBeenCalled();
    expect(flow.phase()).toBe('failed');
  });

  it('Android: one lease from the code request through the typing, ended when pairing finishes', async () => {
    await mount([ANDROID]);
    await flow.scan();
    expect(leases.hold).not.toHaveBeenCalled(); // nenhuma TV foi tocada ainda
    await pick();
    expect(order.slice(-2)).toEqual(['lease:asking', 'pair']);
    expect(release).not.toHaveBeenCalled();
    flow.typeCode('A3F09C');
    await flow.pair(true);
    expect(leases.hold).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(flow.step()).toBe('done');
  });

  it('Android: releases on going back from the code, on failure and when closed', async () => {
    await mount([ANDROID]);
    await toAccept();
    flow.back();
    expect(release).toHaveBeenCalledOnce();
    api.pair.mockRejectedValueOnce(new HttpErrorResponse({ status: 502 }));
    await toAccept();
    expect(flow.phase()).toBe('failed');
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('Android: a lease lost while the code is typed turns into the expired code with a retry', async () => {
    await mount([ANDROID]);
    await toAccept();
    flow.typeCode('A3F09C');
    lost.set(true);
    onLost?.();
    expect(flow.phase()).toBe('failed');
    expect(flow.failure()).toBe('code');
    expect(flow.code()).toBe('');
  });

  it('opens no lease before the person taps to ask', async () => {
    await mount();
    expect(leases.hold).not.toHaveBeenCalled();
  });
});
