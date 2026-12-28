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
      pair: vi.fn().mockResolvedValue(undefined),
      cancelPair: vi.fn().mockResolvedValue(undefined),
      permissionNeeded: vi.fn().mockResolvedValue(true),
      notPaired: vi.fn().mockResolvedValue(false),
      select: vi.fn().mockResolvedValue('ok'),
    };
    lost = signal(false);
    release = vi.fn();
    leases.hold.mockReset().mockImplementation(async () => ({ lost: lost.asReadonly(), release }));
    permission = {
      ask: vi.fn().mockResolvedValue('asked'),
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
