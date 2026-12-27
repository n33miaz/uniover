import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { TimeoutError } from 'rxjs';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { FakeTvStore, createFakeTvStore, makeTv } from '../tv-test-kit';
import { AddFoundTv, TvAddApi } from './tv-add-api';
import { ALLOW_SECONDS, TvAddFlowState } from './tv-add-flow';
import { TvPrefs } from './tv-prefs';
import { TvStore } from './tv-store';

describe('TvAddFlowState', () => {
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

  it('opens searching by the best way, with no tap, and shows the TVs', async () => {
    await mount();
    expect(flow.step()).toBe('scan');
    expect(flow.screen()).toBe(1);
    await flow.open();
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('pc-casa');
    expect(flow.step()).toBe('found');
    expect(flow.screen()).toBe(1);
  });

  it('searches nothing when it is closed before the PCs are read', async () => {
    await mount();
    let answer!: (list: unknown) => void;
    api.pcs.mockReturnValue(new Promise((done) => (answer = done)));
    const opening = flow.open();
    flow.ngOnDestroy();
    answer([{ slug: 'pc-casa', name: 'pc-de-casa-2', online: true }]);
    await opening;
    expect(api.scan).not.toHaveBeenCalled();
  });

  describe('a PC that already controls a TV', () => {
    const askedFor = async (slug: string, found: AddFoundTv[]) => {
      await mount(found);
      flow.switchMs = 0;
      await flow.use({ slug, name: slug, online: true });
      await flow.choose(OTHER);
    };

    it.each([
      ['the account has its TV', 'agente-casa', [OTHER]],
      ['the search shows it with one', 'pc-casa', [SAMSUNG, OTHER]],
    ] as const)('asks before it leaves that TV: %s', async (_, slug, found) => {
      await askedFor(slug, [...found]);
      expect(flow.step()).toBe('swap');
      expect(flow.screen()).toBe(2);
      expect(api.select).not.toHaveBeenCalled();
      expect(api.create).not.toHaveBeenCalled();
      flow.back();
      expect(flow.step()).toBe('found');
      expect(api.select).not.toHaveBeenCalled();
    });

    it('is not asked about when it controls none', async () => {
      await askedFor('pc-casa', [OTHER]);
      expect(flow.step()).toBe('accept');
      expect(api.select).toHaveBeenCalledWith('pc-casa', 'n2');
      flow.ngOnDestroy();
    });

    it('is not asked about for the TV it controls', async () => {
      await mount([SAMSUNG]);
      await flow.scan();
      await flow.choose(SAMSUNG);
      expect(flow.step()).toBe('done');
    });

    it('is asked about only once for the same TV', async () => {
      await mount([SAMSUNG, OTHER]);
      flow.switchMs = 0;
      await acceptAll();
      flow.back();
      await flow.choose(OTHER);
      expect(flow.step()).toBe('swap');
      await flow.accept();
      expect(flow.failure()).toBe('switch');
      flow.back();
      await flow.choose(OTHER);
      expect(flow.step()).toBe('accept');
    });
  });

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

  it('picks the first PC that is on and has no TV', async () => {
    await mount();
    expect(flow.pcs()?.map((pc) => flow.pcState(pc))).toEqual(['off', 'ready', 'taken']);
    expect(flow.pc()?.slug).toBe('pc-casa');
  });

  it('flags the PC list when it does not load and loads again on retry', async () => {
    await mount();
    api.pcs.mockRejectedValueOnce(new Error('rede'));
    await flow.loadPcs();
    expect(flow.pcsFailed()).toBe(true);
    await flow.loadPcs();
    expect(flow.pcsFailed()).toBe(false);
    expect(flow.pcs()).toHaveLength(3);
  });

  it('scans with the PC in use and lists every TV, none of them chosen', async () => {
    await mount();
    let resolve!: (value: unknown) => void;
    api.scan.mockReturnValue(new Promise((done) => (resolve = done)));
    const scanning = flow.scan();
    expect(api.scan).toHaveBeenCalledWith('pc-casa');
    expect(flow.step()).toBe('scan');
    expect(flow.scanStatus()).toBeNull();

    resolve({ status: 'ok', items: [SAMSUNG, OTHER] });
    await scanning;
    expect(flow.step()).toBe('found');
    expect(flow.found()).toEqual([SAMSUNG, OTHER]);
    expect(flow.tv()).toBeNull();
  });

  it('stays on the scan step with the reason when the scan did not work', async () => {
    await mount();
    api.scan.mockResolvedValue({ status: 'offline', items: [] });
    await flow.scan();
    expect(flow.step()).toBe('scan');
    expect(flow.scanStatus()).toBe('offline');

    api.scan.mockRejectedValue(new Error('rede'));
    await flow.scan();
    expect(flow.scanStatus()).toBe('failed');

    api.scan.mockResolvedValue({ status: 'ok', items: [SAMSUNG] });
    await flow.scan();
    expect(flow.step()).toBe('found');
  });

  it('connects nothing until the person taps a TV, not even the only one', async () => {
    await mount([OTHER]);
    await flow.scan();
    expect(flow.found()).toEqual([OTHER]);
    expect(flow.tv()).toBeNull();
    await flow.accept();
    expect(api.create).not.toHaveBeenCalled();
    expect(flow.step()).toBe('found');
  });

  describe('a TV that is already connected', () => {
    const ROKU: AddFoundTv = { id: 'r1', kind: 'roku', name: null, controlled: true };
    const scanWith = async (found: AddFoundTv[]) => {
      await mount(found);
      api.permissionNeeded.mockResolvedValue(false);
      flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    };

    it.each([
      ['Samsung', SAMSUNG],
      ['Android TV', ANDROID],
      ['Roku', ROKU],
    ])('leaves the list: %s', async (_, connected) => {
      await scanWith([connected, OTHER, { ...OTHER, id: 'n9' }]);
      await flow.scan();
      expect(flow.found().map((tv) => tv.id)).toEqual(['n2', 'n9']);
      expect(flow.allConnected()).toBe(false);
    });

    it('leaves the other TV in the list, even with the same name', async () => {
      const twin = { ...OTHER, name: ANDROID.name };
      await scanWith([ANDROID, twin]);
      await flow.scan();
      expect(flow.found()).toEqual([twin]);
    });

    it('tells when every TV that answered is connected, and not when none answered', async () => {
      await scanWith([SAMSUNG]);
      await flow.scan();
      expect(flow.step()).toBe('found');
      expect(flow.found()).toEqual([]);
      expect(flow.allConnected()).toBe(true);
      api.scan.mockResolvedValue({ status: 'ok', items: [] });
      await flow.scan();
      expect(flow.allConnected()).toBe(false);
    });

    it.each([
      ['the TV forgot the PC', SAMSUNG, () => api.permissionNeeded.mockResolvedValue(true)],
      ['the code was never finished', ANDROID, () => api.notPaired.mockResolvedValue(true)],
      ['the API does not list the TV', SAMSUNG, () => api.permissionNeeded.mockResolvedValue(null)],
      ['the API does not say', ANDROID, () => api.notPaired.mockRejectedValue(new Error('500'))],
    ])('stays when %s', async (_, tv, given) => {
      await scanWith([tv, OTHER]);
      given();
      await flow.scan();
      expect(flow.found()).toEqual([tv, OTHER]);
    });

    it('reads the TVs of the account when nobody did it yet', async () => {
      await scanWith([SAMSUNG]);
      const list = store.tvs();
      store.tvs.set(null);
      store.refreshTvs.mockImplementation(async () => store.tvs.set(list));
      await flow.scan();
      expect(flow.allConnected()).toBe(true);
      store.tvs.set(null);
      store.refreshTvs.mockRejectedValue(new Error('offline'));
      await flow.scan();
      expect(flow.found()).toEqual([SAMSUNG]);
    });

    it('stays when the account has no TV with this PC yet', async () => {
      await mount([ROKU]);
      await flow.scan();
      expect(flow.found()).toEqual([ROKU]);
    });

    it('stays when it was created here and still waits for the accept', async () => {
      await mount();
      permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
      await toAccept();
      store.tvs.set([makeTv('nova', { agentSlug: 'pc-casa' })]);
      api.permissionNeeded.mockResolvedValue(false);
      flow.back();
      await flow.scan();
      expect(flow.found()).toEqual([SAMSUNG, OTHER]);
      flow.ngOnDestroy();
    });
  });

  it('ignores a scan answer that arrives after the person chose another way', async () => {
    await mount();
    let resolve!: (value: unknown) => void;
    api.scan.mockReturnValue(new Promise((done) => (resolve = done)));
    const scanning = flow.scan();
    api.scan.mockReturnValue(new Promise(() => undefined));
    void flow.use({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    resolve({ status: 'ok', items: [SAMSUNG] });
    await scanning;
    expect(flow.step()).toBe('scan');
    expect(flow.pc()?.slug).toBe('agente-casa');
    expect(flow.found()).toEqual([]);
  });

  it('creates the TV and waits for "Allow" on a Samsung with a 60 s countdown', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'Samsung UN50');
    expect(permission.ask).toHaveBeenCalledWith('nova');
    expect(permission.waitForGrant).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ timeoutMs: ALLOW_SECONDS * 1000 }),
    );
    expect(flow.step()).toBe('accept');
    expect(flow.phase()).toBe('waiting');
    expect(flow.left()).toBe(60);
    flow.ngOnDestroy();
  });

  it('connects a Roku without asking for "Allow" or a code, which it does not have', async () => {
    const ROKU: AddFoundTv = { id: 'r1', kind: 'roku', name: null, controlled: true };
    await mount([ROKU]);
    await flow.scan();
    expect(flow.tvName(ROKU)).toBe('Roku');
    await flow.choose(ROKU);
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'Roku');
    expect(permission.ask).not.toHaveBeenCalled();
    expect(api.pair).not.toHaveBeenCalled();
    expect(flow.step()).toBe('done');
  });

  it('marks a PC the server says already has a TV and leaves the others to choose', async () => {
    await mount();
    api.pcs.mockResolvedValue([
      { slug: 'pc-off', name: 'pc-do-escritorio', online: false },
      { slug: 'pc-casa', name: 'pc-de-casa-2', online: true },
      { slug: 'agente-casa', name: 'pc-da-sala', online: true },
      { slug: 'pc-quarto', name: 'pc-do-quarto', online: true },
    ]);
    await flow.loadPcs();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await acceptAll();
    expect(flow.failure()).toBe('taken');
    const pcs = flow.pcs()!;
    // `agente-casa` is the PC of the TV already listed; `pc-casa` was refused by the server.
    expect(pcs.map((pc) => flow.pcState(pc))).toEqual(['off', 'taken', 'taken', 'ready']);
  });

  it('never leaves the only PC that is on unchosen because it already has a TV', async () => {
    await mount();
    api.pcs.mockResolvedValue([
      { slug: 'pc-off', name: 'pc-do-escritorio', online: false },
      { slug: 'agente-casa', name: 'pc-da-sala', online: true },
    ]);
    await flow.loadPcs();
    expect(flow.pc()?.slug).toBe('agente-casa');
    expect(flow.pcs()!.map((pc) => flow.pcChoosable(pc))).toEqual([false, true]);
  });

  it('reconnects the TV a PC already has without creating another or asking the TV', async () => {
    await mount();
    // It asked for the accept during the search, and no longer does when the person taps.
    api.permissionNeeded.mockResolvedValueOnce(true).mockResolvedValue(false);
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await acceptAll();
    expect(api.create).not.toHaveBeenCalled();
    expect(permission.ask).not.toHaveBeenCalled();
    expect(flow.step()).toBe('done');
    await flow.finish();
    expect(store.selectTv).toHaveBeenCalledWith('casa');
  });

  it('asks "Allow" again on a known Samsung only when the TV forgot the PC', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await toAccept();
    expect(api.create).not.toHaveBeenCalled();
    expect(permission.ask).toHaveBeenCalledWith('casa');
    flow.ngOnDestroy();
  });

  it('shows a retryable failure, not done, when a known Samsung permission cannot be read', async () => {
    await mount();
    api.permissionNeeded.mockRejectedValue(new Error('500'));
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await acceptAll();
    expect(flow.step()).toBe('accept');
    expect(flow.phase()).toBe('failed');
    expect(flow.failure()).toBe('failed');
    api.permissionNeeded.mockResolvedValue(false);
    await flow.accept();
    expect(flow.step()).toBe('done');
  });

  it('shows a retryable failure, not done, when a known Samsung permission status is unavailable', async () => {
    await mount();
    // The TV is not in the account's list: the API cannot tell whether it still waits for "Allow".
    api.permissionNeeded.mockResolvedValue(null);
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await acceptAll();
    expect(flow.step()).toBe('accept');
    expect(flow.phase()).toBe('failed');
    expect(flow.failure()).toBe('failed');
    expect(permission.ask).not.toHaveBeenCalled();
    api.permissionNeeded.mockResolvedValue(false);
    await flow.accept();
    expect(flow.step()).toBe('done');
  });

  it('knows a Roku is connected without reading any status', async () => {
    await mount([{ id: 'r1', kind: 'roku', name: null, controlled: true }]);
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await flow.scan();
    expect(api.permissionNeeded).not.toHaveBeenCalled();
    expect(api.notPaired).not.toHaveBeenCalled();
    expect(flow.allConnected()).toBe(true);
  });

  it('reconnects a known Android TV without a new code', async () => {
    await mount([ANDROID]);
    api.notPaired.mockResolvedValueOnce(true);
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await acceptAll();
    expect(api.create).not.toHaveBeenCalled();
    expect(api.pair).not.toHaveBeenCalled();
    expect(flow.step()).toBe('done');
  });

  it('asks a known Android TV for the code when its pairing never finished', async () => {
    await mount([ANDROID]);
    api.notPaired.mockResolvedValue(true);
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await acceptAll();
    expect(api.notPaired).toHaveBeenCalledWith('casa');
    expect(api.create).not.toHaveBeenCalled();
    expect(flow.step()).toBe('accept');
    expect(flow.phase()).toBe('code');
    flow.ngOnDestroy();
  });

  it('shows a retryable failure, not done, when a known Android TV state cannot be read', async () => {
    await mount([ANDROID]);
    api.notPaired.mockRejectedValue(new Error('500'));
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await acceptAll();
    expect(flow.phase()).toBe('failed');
    api.notPaired.mockResolvedValue(false);
    await flow.accept();
    expect(flow.step()).toBe('done');
  });

  it('still asks for the code when a switch that was not confirmed in time shows up later', async () => {
    await mount([SAMSUNG, OTHER]);
    flow.pc.set({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    flow.switchMs = 0;
    await flow.scan();
    await pick(OTHER);
    expect(flow.failure()).toBe('switch');

    // The connector finished the switch after the step gave up: the search now shows the new TV as the PC's own.
    flow.back();
    api.scan.mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
    await acceptAll();
    expect(flow.step()).toBe('accept');
    expect(flow.phase()).toBe('code');
    flow.ngOnDestroy();
  });

  describe('confirming the switch with a slow PC', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    /** Every confirming search takes `takes` ms on the PC and is cancelled at the limit the step gave it. */
    const slowPc = (takes: number) =>
      api.scan.mockImplementation(
        (_slug: string, ms: number) =>
          new Promise((resolve, reject) => {
            if (takes < ms) {
              const items = [{ ...OTHER, controlled: true }];
              setTimeout(() => resolve({ status: 'ok', items }), takes);
            } else setTimeout(() => reject(new TimeoutError()), ms);
          }),
      );
    const limits = () => api.scan.mock.calls.slice(1).map((call) => call[1] as number);

    it('confirms the switch when every search of the PC takes eight seconds', async () => {
      await mount([OTHER]);
      await flow.scan();
      slowPc(8_000);
      const accepted = pick();
      await vi.advanceTimersByTimeAsync(130_000);
      await accepted;
      expect(flow.phase()).toBe('code');
      expect(limits()).toEqual([6_000, 12_000]);
    });

    it('raises the limit up to what the API waits and never past the total of the switch', async () => {
      await mount([OTHER]);
      flow.switchMs = 100_000;
      await flow.scan();
      slowPc(Infinity);
      const accepted = pick();
      await vi.advanceTimersByTimeAsync(100_000);
      await accepted;
      expect(flow.failure()).toBe('switch');
      // 6 + 3 + 12 + 3 + 24 + 3 + 32 + 3 = 86 s: the last search gets the 14 s that are left.
      expect(limits()).toEqual([6_000, 12_000, 24_000, 32_000, 14_000]);
    });

    it('keeps the short limit when the search failed at once instead of running late', async () => {
      await mount([OTHER]);
      await flow.scan();
      api.scan
        .mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }))
        .mockResolvedValue({ status: 'ok', items: [{ ...OTHER, controlled: true }] });
      const accepted = pick();
      await vi.advanceTimersByTimeAsync(10_000);
      await accepted;
      expect(limits()).toEqual([6_000, 6_000]);
    });
  });

  it('polls the admin list for the new TV, not the owner-only pending list', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    const stillNeeded = permission.waitForGrant.mock.calls[0][0] as () => Promise<boolean>;
    expect(await stillNeeded()).toBe(true);
    expect(api.permissionNeeded).toHaveBeenCalledWith('nova');
    expect(permission.stillPending).not.toHaveBeenCalled();
    flow.ngOnDestroy();
  });

  it('does not take the first poll before the prompt shows as the grant', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    const stillNeeded = permission.waitForGrant.mock.calls[0][0] as () => Promise<boolean>;
    api.permissionNeeded.mockResolvedValue(false);
    expect(await stillNeeded()).toBe(true);
    api.permissionNeeded.mockResolvedValue(true);
    expect(await stillNeeded()).toBe(true);
    api.permissionNeeded.mockResolvedValue(false);
    expect(await stillNeeded()).toBe(false);
    flow.ngOnDestroy();
  });

  it('keeps waiting when the poll cannot read the list', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    const stillNeeded = permission.waitForGrant.mock.calls[0][0] as () => Promise<boolean>;
    api.permissionNeeded.mockRejectedValue(new Error('rede'));
    expect(await stillNeeded()).toBe(true);
    flow.ngOnDestroy();
  });

  it('stops the poll when the person goes back or leaves', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    const stillNeeded = permission.waitForGrant.mock.calls[0][0] as () => Promise<boolean>;
    flow.back();
    api.permissionNeeded.mockClear();
    expect(await stillNeeded()).toBe(false);
    expect(api.permissionNeeded).not.toHaveBeenCalled();
  });

  it('counts the seconds down while it waits and stops when it leaves', async () => {
    vi.useFakeTimers();
    try {
      await mount();
      permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
      await toAccept();
      vi.advanceTimersByTime(3000);
      expect(flow.left()).toBe(57);
      flow.ngOnDestroy();
      vi.advanceTimersByTime(3000);
      expect(flow.left()).toBe(57);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says the prompt expired when the API still shows it and asks again on retry', async () => {
    await mount();
    pollTimes(3);
    await acceptAll();
    expect(flow.phase()).toBe('expired');
    expect(flow.canConfirm()).toBe(false);
    permission.waitForGrant.mockResolvedValue(true);
    await flow.askAllow();
    expect(permission.ask).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(flow.step()).toBe('done');
  });

  it('asks "Allow" on every new Samsung', async () => {
    await mount();
    await toAccept();
    expect(permission.ask).toHaveBeenCalledWith('nova');
    expect(flow.step()).toBe('done');
  });

  it('finishes when the API shows the prompt and then no longer does', async () => {
    await mount();
    api.permissionNeeded
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    pollTimes(5);
    await acceptAll();
    expect(flow.step()).toBe('done');
  });

  it('lets the person confirm "Allow" on a new Samsung the API never shows as pending', async () => {
    await mount();
    api.permissionNeeded.mockResolvedValue(false);
    pollTimes(3);
    await acceptAll();
    expect(flow.phase()).toBe('confirm');
    expect(flow.canConfirm()).toBe(true);
    flow.confirmAllow();
    expect(flow.step()).toBe('done');
  });

  it('takes the confirmation during the countdown and stops the poll', async () => {
    await mount();
    api.permissionNeeded.mockResolvedValue(false);
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    const stillNeeded = permission.waitForGrant.mock.calls[0][0] as () => Promise<boolean>;
    expect(await stillNeeded()).toBe(true);
    expect(flow.canConfirm()).toBe(true);
    flow.confirmAllow();
    expect(flow.step()).toBe('done');
    api.permissionNeeded.mockClear();
    expect(await stillNeeded()).toBe(false);
    expect(api.permissionNeeded).not.toHaveBeenCalled();
  });

  it('does not take the confirmation while the API still shows the prompt', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    const stillNeeded = permission.waitForGrant.mock.calls[0][0] as () => Promise<boolean>;
    expect(await stillNeeded()).toBe(true);
    expect(flow.canConfirm()).toBe(false);
    flow.confirmAllow();
    expect(flow.phase()).toBe('waiting');
    flow.ngOnDestroy();
  });

  it('does not take a TV that left the admin list as the grant', async () => {
    await mount();
    permission.waitForGrant.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    const stillNeeded = permission.waitForGrant.mock.calls[0][0] as () => Promise<boolean>;
    expect(await stillNeeded()).toBe(true);
    api.permissionNeeded.mockResolvedValue(null);
    expect(await stillNeeded()).toBe(true);
    flow.ngOnDestroy();
  });

  it('keeps the created TV when the person goes back and accepts again on the same PC', async () => {
    await mount();
    permission.waitForGrant.mockResolvedValue(false);
    await toAccept();
    flow.back();
    expect(flow.step()).toBe('found');
    await pick();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(flow.pcState(flow.pc()!)).toBe('ready');
  });

  it('pairs an Android TV with the code shown on it', async () => {
    await mount([ANDROID]);
    await toAccept();
    expect(api.pair).toHaveBeenCalledWith('nova', undefined);
    expect(flow.phase()).toBe('code');
    expect(flow.typeCode('a3-f0 9c')).toBe('A3F09C');
    expect(flow.codeOk()).toBe(true);
    await flow.pair(true);
    expect(api.pair).toHaveBeenLastCalledWith('nova', 'A3F09C');
    expect(flow.step()).toBe('done');
  });

  it('does not send an incomplete code', async () => {
    await mount([ANDROID]);
    await toAccept();
    flow.typeCode('a3');
    await flow.pair(true);
    expect(api.pair).toHaveBeenCalledTimes(1);
    expect(flow.phase()).toBe('code');
  });

  it.each([
    [{ status: 502, error: { agentError: 'invalid_code' } }, 'code', 'O código não serviu'],
    [{ status: 403 }, 'failed', 'Não deu para conectar'],
  ] as const)('maps a pairing error %o to the failure %s', async (init, failure, text) => {
    await mount([ANDROID]);
    await toAccept();
    flow.typeCode('A3F09C');
    api.pair.mockRejectedValue(new HttpErrorResponse(init));
    await flow.pair(true);
    expect(flow.phase()).toBe('failed');
    expect(flow.failure()).toBe(failure);
    expect(flow.failureText().title).toBe(text);
  });

  it('drops the pending pairing when the person goes back from the code', async () => {
    await mount([ANDROID]);
    await toAccept();
    flow.back();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
    expect(flow.step()).toBe('found');
  });

  it('drops the pending pairing when the flow is closed on the code', async () => {
    await mount([ANDROID]);
    await toAccept();
    flow.ngOnDestroy();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
  });

  it('says when the PC already has a TV', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    expect(flow.phase()).toBe('failed');
    expect(flow.failure()).toBe('taken');
    expect(flow.failureText().how).toBe('Este PC já controla uma TV.');
  });

  it('reports a generic failure when creating the TV fails otherwise', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 500 }));
    await toAccept();
    expect(flow.failure()).toBe('failed');
    expect(flow.failureText().title).toBe('Não deu para conectar');
  });

  it.each([
    ['unreachable', 'unreachable', 'A TV não respondeu'],
    ['unsupported', 'unsupported', 'O PC precisa de atualização'],
    ['failed', 'failed', 'Não deu para conectar'],
  ] as const)('maps the prompt outcome %s to the failure %s', async (outcome, failure, text) => {
    await mount();
    permission.ask.mockResolvedValue(outcome);
    await toAccept();
    expect(flow.phase()).toBe('failed');
    expect(flow.failure()).toBe(failure);
    expect(flow.failureText().title).toBe(text);
  });

  it('switches the remote to the new TV and keeps the trimmed nickname on finish', async () => {
    await mount();
    await toAccept();
    listNewTv();
    expect(flow.nameMax).toBe(20);
    flow.nickname.set(' Sala ');
    await flow.finish();
    expect(store.refreshTvs).toHaveBeenCalled();
    expect(store.selectTv).toHaveBeenCalledWith('nova');
    expect(prefs.set).toHaveBeenCalledWith({ name: 'Sala' });
  });

  it('keeps the brand name when no nickname is typed', async () => {
    await mount();
    await toAccept();
    listNewTv();
    await flow.finish();
    expect(store.selectTv).toHaveBeenCalledWith('nova');
    expect(prefs.set).not.toHaveBeenCalled();
  });

  it('changes nothing on finish when no TV was created', async () => {
    await mount();
    await flow.finish();
    expect(store.refreshTvs).not.toHaveBeenCalled();
    expect(store.selectTv).not.toHaveBeenCalled();
  });

  it('does not rename the previous TV when the list did not bring the new one', async () => {
    await mount();
    await toAccept();
    flow.nickname.set('Quarto');
    expect(await flow.finish()).toBe(false);
    expect(prefs.set).not.toHaveBeenCalled();
  });

  it('says the nickname was not saved when the list cannot be read on finish', async () => {
    await mount();
    await toAccept();
    store.refreshTvs.mockRejectedValue(new Error('500'));
    flow.nickname.set('Quarto');
    expect(await flow.finish()).toBe(false);
    expect(store.selectTv).toHaveBeenCalledWith('nova');
    expect(prefs.set).not.toHaveBeenCalled();
  });

  it('numbers equal labels by id, skips a name in use and creates the TV without the number', async () => {
    const plain = (id: string, name: string | null = null): AddFoundTv => ({
      id,
      kind: 'android',
      name,
      controlled: id === 'b',
    });
    const [b, a, taken, only] = [
      plain('b'),
      plain('a'),
      plain('c', 'Android TV 1'),
      plain('d', 'TCL S65'),
    ];
    await mount([b, a, taken, only]);
    await flow.scan();
    const names = () => [b, a, taken, only].map((tv) => flow.tvName(tv));
    expect(names()).toEqual(['Android TV 3', 'Android TV 2', 'Android TV 1', 'TCL S65']);
    api.scan.mockResolvedValue({ status: 'ok', items: [only, taken, a, b] });
    await flow.scan();
    expect(names()).toEqual(['Android TV 3', 'Android TV 2', 'Android TV 1', 'TCL S65']);
    await flow.choose(b);
    expect(api.create).toHaveBeenCalledWith('pc-casa', 'Android TV');
  });

  it('sends one create for a double tap and keeps the TV on screen', async () => {
    await mount();
    await flow.scan();
    let resolve!: (value: unknown) => void;
    api.create.mockReturnValue(new Promise((done) => (resolve = done)));
    void flow.choose(SAMSUNG);
    void flow.choose(SAMSUNG);
    expect(api.create).toHaveBeenCalledTimes(1);
    resolve({ id: 'nova' });
    await settle();
    expect(flow.phase()).not.toBe('failed');
  });

  it('ignores a create that answers after the person went back and chose another PC', async () => {
    await mount();
    await flow.scan();
    let resolve!: (value: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    void flow.choose(SAMSUNG);
    flow.back();
    await flow.use({ slug: 'pc-quarto', name: 'pc-do-quarto', online: true });
    api.create.mockResolvedValue({ id: 'outra' });
    void flow.choose(SAMSUNG);
    await settle();
    resolve({ id: 'antiga' });
    await settle();
    store.refreshTvs.mockImplementation(async () => {
      store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('outra')]);
    });
    await flow.finish();
    expect(store.selectTv).toHaveBeenCalledWith('outra');
  });

  it('searches by another PC on the way back from a refused one, never by it', async () => {
    await mount();
    api.create.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
    await toAccept();
    api.scan.mockClear();
    flow.back();
    expect(flow.step()).toBe('scan');
    await settle();
    expect(flow.step()).toBe('found');
    expect(api.scan).toHaveBeenCalledExactlyOnceWith('agente-casa');
    await flow.use({ slug: 'pc-casa', name: 'pc-de-casa-2', online: true });
    expect(api.scan).toHaveBeenCalledTimes(1);
    expect(flow.pc()?.slug).toBe('agente-casa');
  });

  /** Accepts on `pc-casa`, leaves before the create answers and returns the late refusal. */
  const leaveBeforeRefusal = async () => {
    await mount();
    await flow.scan();
    let reject!: (error: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
    void flow.choose(SAMSUNG);
    flow.back();
    return async () => {
      reject(new HttpErrorResponse({ status: 409 }));
      await settle();
    };
  };

  it.each(['found', 'scan', 'swap'] as const)(
    'searches by another PC when this one is refused after the person went back to the %s step',
    async (at) => {
      const refuse = await leaveBeforeRefusal();
      if (at === 'swap') await flow.choose(OTHER);
      if (at === 'scan') {
        api.scan.mockReturnValueOnce(new Promise(() => undefined));
        void flow.scan();
      }
      expect(flow.step()).toBe(at);
      api.scan.mockClear();
      await refuse();
      expect(flow.step()).toBe('found');
      expect(flow.pc()?.slug).toBe('agente-casa');
      expect(api.scan).toHaveBeenCalledExactlyOnceWith('agente-casa');
      await flow.use({ slug: 'pc-casa', name: 'pc-de-casa-2', online: true });
      expect(api.scan).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps the other PC chosen when an abandoned creation is refused', async () => {
    const refuse = await leaveBeforeRefusal();
    await flow.use({ slug: 'agente-casa', name: 'pc-da-sala', online: true });
    await refuse();
    expect(flow.step()).toBe('found');
    expect(flow.pc()?.slug).toBe('agente-casa');
    expect(flow.pcChoosable({ slug: 'pc-casa', name: 'pc-de-casa-2', online: true })).toBe(false);
  });

  it('reconnects the TV the list shows by the time the creation is refused', async () => {
    const refuse = await leaveBeforeRefusal();
    store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('sua', { agentSlug: 'pc-casa' })]);
    await refuse();
    permission.ask.mockClear();
    api.permissionNeeded.mockResolvedValue(false);
    await pick();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(permission.ask).not.toHaveBeenCalled();
    expect(flow.step()).toBe('done');
  });

  it.each(['before', 'after'] as const)(
    'reuses the TV still being created when accepting again %s it answers',
    async (when) => {
      await mount();
      await flow.scan();
      let resolve!: (value: unknown) => void;
      api.create.mockReturnValueOnce(new Promise((done) => (resolve = done)));
      void pick();
      flow.back();
      if (when === 'after') {
        resolve({ id: 'nova' });
        await settle();
      }
      void pick();
      resolve({ id: 'nova' });
      await settle();
      expect(api.create).toHaveBeenCalledTimes(1);
      expect(permission.ask).toHaveBeenCalledExactlyOnceWith('nova');
      expect(flow.step()).toBe('done');
    },
  );

  it('still asks for the code when the list already shows the TV created before going back', async () => {
    await mount([ANDROID]);
    await flow.scan();
    let resolve!: (value: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    void pick();
    flow.back();
    resolve({ id: 'nova' });
    await settle();
    store.tvs.set([makeTv('casa', { isDefault: true }), makeTv('nova', { agentSlug: 'pc-casa' })]);
    await pick();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(flow.phase()).toBe('code');
    expect(api.pair).toHaveBeenCalledWith('nova', undefined);
  });

  it('creates again after an abandoned creation fails', async () => {
    await mount();
    await flow.scan();
    let reject!: (error: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
    void pick();
    flow.back();
    reject(new HttpErrorResponse({ status: 500 }));
    await settle();
    await pick();
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(flow.step()).toBe('done');
  });

  it('shows the failure of a creation still on its way to the attempt that waits for it', async () => {
    await mount();
    await flow.scan();
    let reject!: (error: unknown) => void;
    api.create.mockReturnValueOnce(new Promise((_, fail) => (reject = fail)));
    void pick();
    flow.back();
    void pick();
    reject(new HttpErrorResponse({ status: 500 }));
    await settle();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(flow.failure()).toBe('failed');
    await pick();
    expect(api.create).toHaveBeenCalledTimes(2);
  });

  it('cancels an Android code request that is still on its way when the person goes back', async () => {
    await mount([ANDROID]);
    api.pair.mockReturnValue(new Promise(() => undefined));
    await toAccept();
    expect(flow.phase()).toBe('asking');
    flow.back();
    expect(api.cancelPair).toHaveBeenCalledWith('nova');
  });

  it('clears the typed code when the person goes back or leaves', async () => {
    await mount([ANDROID]);
    await toAccept();
    flow.typeCode('A3F09C');
    flow.back();
    expect(flow.code()).toBe('');
  });

  it('keeps the typed code when an abandoned code request answers late', async () => {
    await mount([ANDROID]);
    let resolve!: (value: unknown) => void;
    api.pair.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    await toAccept(); // o pedido já saiu (depois do texto e do aval) quando a pessoa volta
    flow.back();
    await pick();
    flow.typeCode('A3F09C');
    resolve(undefined);
    await settle();
    expect(flow.code()).toBe('A3F09C');
    expect(flow.phase()).toBe('code');
  });

  it('sends one code request for a double tap', async () => {
    await mount([ANDROID]);
    let resolve!: (value: unknown) => void;
    api.pair.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    api.pair.mockRejectedValue(new HttpErrorResponse({ status: 429 }));
    await flow.scan();
    void flow.choose(ANDROID);
    void flow.choose(ANDROID);
    await settle();
    resolve(undefined);
    await settle();
    expect(api.pair).toHaveBeenCalledTimes(1);
    expect(flow.phase()).toBe('code');
  });

  it('sends one scan for a double tap', async () => {
    await mount();
    let resolve!: (value: unknown) => void;
    api.scan.mockReturnValueOnce(new Promise((done) => (resolve = done)));
    api.scan.mockResolvedValue({ status: 'busy', items: [] });
    void flow.scan();
    void flow.scan();
    resolve({ status: 'ok', items: [SAMSUNG] });
    await settle();
    expect(api.scan).toHaveBeenCalledTimes(1);
    expect(flow.step()).toBe('found');
  });

  it('sends one prompt request for a double tap on try again', async () => {
    await mount();
    pollTimes(3);
    await acceptAll();
    expect(flow.phase()).toBe('expired');
    permission.ask.mockClear();
    permission.ask.mockReturnValue(new Promise(() => undefined));
    void flow.askAllow();
    void flow.askAllow();
    await settle();
    expect(permission.ask).toHaveBeenCalledTimes(1);
    flow.ngOnDestroy();
  });

  it('scans again by the same way when the scan never answered', async () => {
    await mount();
    api.scan.mockReturnValueOnce(new Promise(() => undefined));
    void flow.scan();
    await flow.use(flow.pc()!);
    expect(api.scan).toHaveBeenCalledTimes(2);
    expect(flow.step()).toBe('found');
  });

  it('says the passkey was not confirmed when creating the TV needs it', async () => {
    await mount();
    api.create.mockRejectedValue(
      new HttpErrorResponse({
        status: 403,
        error: { type: 'https://uniover.app/problems/step-up-required', code: 'step_up_required' },
      }),
    );
    await toAccept();
    expect(flow.failure()).toBe('stepup');
    expect(flow.failureText().how).toContain('passkey');
  });

  describe('phone lease', () => {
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

  describe('a step that never answers', () => {
    const never = () => new Promise<never>(() => undefined);
    const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

    it('gives up on a PC list that never arrives and lets it be read again', async () => {
      await mount();
      flow.waitMs = 10;
      api.pcs.mockImplementationOnce(never);
      await flow.loadPcs();
      expect(flow.pcsFailed()).toBe(true);
      await flow.loadPcs();
      expect(flow.pcsFailed()).toBe(false);
    });

    it('gives up on a scan the PC never answers and scans again on retry', async () => {
      await mount();
      flow.waitMs = 10;
      api.scan.mockImplementationOnce(never);
      await flow.scan();
      expect(flow.step()).toBe('scan');
      expect(flow.scanStatus()).toBe('timeout');
      await flow.scan();
      expect(flow.step()).toBe('found');
    });

    it('gives up on a Samsung prompt request that never answers, and asks again on retry', async () => {
      await mount();
      flow.waitMs = 10;
      permission.ask.mockImplementationOnce(never);
      await acceptAll();
      expect(flow.phase()).toBe('failed');
      expect(flow.failure()).toBe('timeout');
      expect(flow.failureText().title).toBe('A TV demorou para responder');
      expect(release).toHaveBeenCalled();
      await flow.accept();
      expect(flow.step()).toBe('done');
      expect(api.create).toHaveBeenCalledTimes(1);
    });

    it('gives up on an Android TV that never shows the code and asks again on retry', async () => {
      await mount([ANDROID]);
      flow.waitMs = 10;
      api.pair.mockImplementationOnce(never);
      await acceptAll();
      expect(flow.phase()).toBe('failed');
      expect(flow.failure()).toBe('timeout');
      await flow.accept();
      expect(flow.phase()).toBe('code');
    });

    it('gives up on a typed code that is never answered, clears it and ends the lease', async () => {
      await mount([ANDROID]);
      await toAccept();
      flow.waitMs = 10;
      api.pair.mockImplementationOnce(never);
      flow.typeCode('A3F09C');
      await flow.pair(true);
      expect(flow.phase()).toBe('failed');
      expect(flow.failure()).toBe('timeout');
      expect(flow.code()).toBe('');
      expect(release).toHaveBeenCalledOnce();
      expect(api.cancelPair).not.toHaveBeenCalled();
    });

    it('gives up on a reconnect check that never answers', async () => {
      await mount([SAMSUNG]);
      store.tvs.set([makeTv('casa', { agentSlug: 'pc-casa', kind: 'samsung' })]);
      flow.waitMs = 10;
      api.permissionNeeded.mockImplementation(never);
      await acceptAll();
      expect(flow.phase()).toBe('failed');
      expect(flow.failure()).toBe('timeout');
    });

    it('shows the list as loading while it is read again, and as failed when that read fails', async () => {
      await mount();
      flow.waitMs = 10;
      api.pcs.mockImplementationOnce(never);
      const reading = flow.loadPcs();
      expect(flow.pcs()).toBeNull();
      await reading;
      expect(flow.pcs()).toBeNull();
      expect(flow.pcsFailed()).toBe(true);
    });

    it('ignores a slower older PC list read when a newer one has answered', async () => {
      await mount();
      let slow!: (value: unknown) => void;
      api.pcs.mockImplementationOnce(() => new Promise((done) => (slow = done)));
      const first = flow.loadPcs();
      const second = flow.loadPcs();
      await second;
      const fresh = flow.pcs();
      slow([{ slug: 'old', name: 'old', online: false }]);
      await first;
      expect(flow.pcs()).toBe(fresh);
    });

    it('gives up on a lease that never opens before asking for the Samsung prompt', async () => {
      await mount();
      flow.waitMs = 10;
      leases.hold.mockImplementationOnce(never);
      await acceptAll();
      expect(flow.phase()).toBe('failed');
      expect(flow.failure()).toBe('timeout');
      expect(permission.ask).not.toHaveBeenCalled();
    });

    it('releases a lease that opens only after the step gave up', async () => {
      await mount();
      flow.waitMs = 10;
      let opened!: (value: unknown) => void;
      leases.hold.mockImplementationOnce(() => new Promise((done) => (opened = done)));
      await acceptAll();
      expect(flow.failure()).toBe('timeout');
      opened({ lost: lost.asReadonly(), release });
      await settle();
      expect(release).toHaveBeenCalled();
    });

    it('gives up on a lease that never opens before asking an Android TV for its code', async () => {
      await mount([ANDROID]);
      flow.waitMs = 10;
      leases.hold.mockImplementationOnce(never);
      await acceptAll();
      expect(flow.failure()).toBe('timeout');
      expect(api.pair).not.toHaveBeenCalled();
    });

    it('does not let one stalled grant check hold the wait forever', async () => {
      await mount();
      flow.waitMs = 10;
      api.permissionNeeded.mockImplementation(never);
      let result: boolean | undefined;
      permission.waitForGrant.mockImplementation(async (stillNeeded: () => Promise<boolean>) => {
        result = await stillNeeded();
        return false;
      });
      await acceptAll();
      expect(result).toBe(true);
    });

    it('lets "Concluir" finish when the list read never answers', async () => {
      await mount();
      flow.waitMs = 10;
      await acceptAll();
      store.refreshTvs.mockImplementation(never);
      await expect(flow.finish()).rejects.toBeDefined();
    });

    it('keeps the passkey step out of the limit: creating the TV may take the person a while', async () => {
      await mount();
      flow.waitMs = 10;
      let made!: (value: { id: string }) => void;
      api.create.mockImplementationOnce(() => new Promise((done) => (made = done)));
      await flow.scan();
      void flow.choose(SAMSUNG);
      await wait(30);
      expect(flow.phase()).toBe('creating');
      made({ id: 'nova' });
      await settle();
      expect(flow.phase()).not.toBe('failed');
    });
  });
});
