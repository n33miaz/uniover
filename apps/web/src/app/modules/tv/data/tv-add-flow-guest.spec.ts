import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { AddFoundTv, TvAddApi } from './tv-add-api';
import { TvAddFlowState } from './tv-add-flow';
import { TvPrefs } from './tv-prefs';
import { TvStore } from './tv-store';

describe('TvAddFlowState', () => {
  const SAMSUNG: AddFoundTv = { id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true };
  const OTHER: AddFoundTv = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };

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
    release = vi.fn(() => order.push('release'));
    leases.hold.mockReset().mockImplementation(async () => {
      order.push(`lease:${flow.phase()}`);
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

  describe('for an account that is not the administrator', () => {
    const OWN = { slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId: 'tv-ana' };
    const EMPTY = { slug: 'pc-novo', name: 'pc-novo', online: true, tvId: null };

    const mountOwn = async (
      found: AddFoundTv[],
      permissions = ['module:tv', 'tv:control'],
      pcs: unknown[] = [EMPTY, OWN],
    ) => {
      await mount(found);
      TestBed.inject(SessionState).setUser({
        id: 'ana',
        email: 'ana@example.com',
        displayName: 'Ana',
        role: 'guest',
        permissions,
      });
      await mountMore(pcs);
    };
    const mountMore = async (pcs: unknown[]) => {
      api.pcs.mockResolvedValue(pcs);
      await flow.loadPcs();
    };

    it('keeps an own PC without a TV out of the choice and marks the one that has it', async () => {
      await mountOwn([SAMSUNG]);
      expect(flow.pcs()?.map((pc) => flow.pcState(pc))).toEqual(['no-tv', 'ready']);
      expect(flow.pcs()?.map((pc) => flow.pcChoosable(pc))).toEqual([false, true]);
      expect(flow.pc()?.slug).toBe('pc-ana');
    });

    it('has nothing to choose when no own PC has a TV', async () => {
      await mountOwn([SAMSUNG], undefined, [EMPTY]);
      expect(flow.noWay()).toBe(true);
      expect(flow.pc()).toBeNull();
    });

    describe('with a PC shared with it', () => {
      const SHARED = { ...EMPTY, slug: 'pc-bia', name: 'pc-da-bia', shared: true, inUse: false };
      const USED = { ...SHARED, slug: 'pc-caio', name: 'pc-do-caio', inUse: true };

      it('searches by a free one only when no own PC can', async () => {
        await mountOwn([OTHER], undefined, [SHARED, OWN]);
        expect(flow.pc()?.slug).toBe('pc-ana');
        expect(flow.otherWay()?.slug).toBe('pc-bia');
        await mountMore([EMPTY, USED, SHARED]);
        expect(flow.pc()?.slug).toBe('pc-bia');
      });

      it('shows one in use and never searches by it', async () => {
        await mountOwn([OTHER], undefined, [USED]);
        expect(flow.pcs()).toHaveLength(1);
        expect(flow.pcState(flow.pcs()![0])).toBe('taken');
        expect(flow.noWay()).toBe(true);
        await flow.use(flow.pcs()![0]);
        await flow.scan();
        expect(api.scan).not.toHaveBeenCalled();
      });

      it('creates the TV on a free one, without asking to change TV', async () => {
        await mountOwn([OTHER], undefined, [SHARED]);
        api.scan
          .mockResolvedValueOnce({ status: 'ok', items: [SAMSUNG, OTHER] })
          .mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
        await flow.scan();
        await flow.choose(OTHER);
        expect(flow.step()).toBe('accept');
        expect(api.create).toHaveBeenCalledWith('pc-bia', 'TCL S65');
        expect(api.pair).toHaveBeenCalledWith('nova', undefined);
        flow.ngOnDestroy();
      });

      it('says it controls a TV when the API refuses, and does not use it again', async () => {
        await mountOwn([SAMSUNG], undefined, [SHARED]);
        // The account may see the TV of that PC already: it does not make the PC usable.
        store.tvs.set([makeTv('bia', { agentSlug: 'pc-bia' })]);
        api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
        await acceptAll();
        expect(flow.failureText().how).toBe('Este PC já controla uma TV.');
        flow.back();
        expect(flow.noWay()).toBe(true);
        expect(flow.pcState(flow.pcs()![0])).toBe('taken');
      });
    });

    it('switches to a new Android TV and pairs the TV of the PC, creating none', async () => {
      await mountOwn([OTHER]);
      api.scan
        .mockResolvedValueOnce({ status: 'ok', items: [OTHER] })
        .mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
      await toAccept();
      expect(api.select).toHaveBeenCalledWith('pc-ana', 'n2');
      expect(flow.phase()).toBe('code');
      flow.code.set('A3F09C');
      await flow.pair(true);
      expect(api.pair.mock.calls.map((call) => call[0])).toEqual(['tv-ana', 'tv-ana']);
      expect(api.pair.mock.calls[1][1]).toBe('A3F09C');
      expect(api.create).not.toHaveBeenCalled();
      expect(flow.step()).toBe('done');
      flow.ngOnDestroy();
    });

    it('asks "Allow" on the TV of the PC, creating none', async () => {
      await mountOwn([SAMSUNG]);
      permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
      await toAccept();
      expect(permission.ask).toHaveBeenCalledWith('tv-ana');
      expect(api.create).not.toHaveBeenCalled();
      flow.ngOnDestroy();
    });

    it.each([
      ['a Samsung', { ...SAMSUNG, controlled: false }, ['module:tv', 'tv:launch']],
      ['an Android TV', OTHER, ['module:tv']],
    ] as const)(
      'does not switch the PC to %s the account may not ask to accept',
      async (_name, found, permissions) => {
        await mountOwn([found], [...permissions]);
        await flow.scan();
        await flow.choose(found);
        expect(flow.step()).toBe('accept');
        expect(flow.failure()).toBe('permission');
        expect(api.select).not.toHaveBeenCalled();
        expect(permission.ask).not.toHaveBeenCalled();
      },
    );

    it('does not ask "Allow" again on a TV that forgot the PC when the account may not', async () => {
      await mountOwn([SAMSUNG], ['module:tv', 'tv:launch']);
      await flow.scan();
      await flow.choose(SAMSUNG);
      expect(api.permissionNeeded).toHaveBeenLastCalledWith('tv-ana');
      expect(flow.phase()).toBe('failed');
      expect(flow.failure()).toBe('permission');
      expect(permission.ask).not.toHaveBeenCalled();
    });

    it('lets who only opens apps ask an Android TV for the code', async () => {
      await mountOwn([OTHER], ['module:tv', 'tv:launch']);
      api.scan
        .mockResolvedValueOnce({ status: 'ok', items: [OTHER] })
        .mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
      await acceptAll();
      expect(flow.phase()).toBe('code');
      flow.ngOnDestroy();
    });

    it('chooses no TV on finish when the account changed while the list was read', async () => {
      const roku: AddFoundTv = { ...SAMSUNG, kind: 'roku' };
      await mountOwn([roku]);
      api.scan.mockResolvedValueOnce({ status: 'ok', items: [{ ...roku, controlled: false }] });
      await acceptAll();
      expect(flow.step()).toBe('done');
      store.refreshTvs.mockImplementation(async () => {
        TestBed.inject(SessionState).setUser({
          id: 'bia',
          email: 'bia@example.com',
          displayName: 'Bia',
          role: 'guest',
          permissions: ['module:tv'],
        });
      });
      await flow.finish();
      expect(store.selectTv).not.toHaveBeenCalled();
      expect(prefs.set).not.toHaveBeenCalled();
    });
  });
});
