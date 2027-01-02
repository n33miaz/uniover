import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { makeTv } from '../tv-test-kit';
import { type FakeTvPlugin, createFakeTvPlugin } from './transport/fake-tv-plugin';
import { PhoneTvs } from './transport/phone-tvs';
import { type AddPc, TvAddApi } from './tv-add-api';
import { TV_HANDOVER_CONFIG, TvPcHandover, handoverStorageKey } from './tv-pc-handover';
import { TvPhoneAccess } from './tv-phone-access';
import { TvSelection } from './tv-selection';
import type { TvSummary } from './tv-types';

const PC: AddPc = {
  slug: 'pc-sala',
  name: 'Notebook',
  online: true,
  tvId: null,
  takesPermission: true,
};
const SALA = makeTv('sala', { kind: 'samsung', appOnly: true, agentSlug: null, isOwner: true });
const ON = { reachable: true, needsPairing: false, power: 'on' } as const;
const WAITS = [1_000, 10_000];
const LOOK = 500;

interface Given {
  readonly tv?: Partial<TvSummary>;
  readonly status?: Parameters<FakeTvPlugin['state']>[1];
  readonly pcs?: readonly AddPc[];
  readonly enabled?: boolean;
  readonly permissions?: readonly string[];
}

describe('TvPcHandover', () => {
  const reachablePcs = vi.fn();
  const access = { startAlone: vi.fn(), release: vi.fn() };
  let plugin: FakeTvPlugin;
  let page: EnvironmentInjector;

  const settle = async (ms = 0) => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
  };
  const signIn = (id: string, permissions?: readonly string[]) =>
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@example.com`,
      displayName: id,
      role: permissions ? 'guest' : 'owner',
      ...(permissions ? { permissions } : {}),
    });
  const open = async (given: Given = {}) => {
    reachablePcs.mockResolvedValue(given.pcs ?? [PC]);
    plugin?.remove();
    plugin = createFakeTvPlugin();
    plugin.givesPermission();
    plugin.has('n1', 'Sala', 'samsung');
    plugin.install();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvAddApi, useValue: { reachablePcs } },
        { provide: TvPhoneAccess, useValue: access },
        {
          provide: TV_HANDOVER_CONFIG,
          useValue: { enabled: given.enabled ?? true, waitsMs: WAITS, lookMs: LOOK },
        },
      ],
    });
    signIn('1', given.permissions);
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    phones.move('n1', 'sala');
    plugin.state('n1', given.status ?? ON);
    TestBed.inject(TvSelection).setTvs([{ ...SALA, ...given.tv }]);
    page = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    page.runInContext(() => TestBed.inject(TvPcHandover).start());
    await settle();
  };
  const started = () =>
    access.startAlone.mock.calls.map(([tv, pc]) => `${(tv as TvSummary).id} ${(pc as AddPc).slug}`);

  const kept = () => JSON.parse(localStorage.getItem(handoverStorageKey('1')) ?? '{}');

  beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    vi.useFakeTimers();
    access.startAlone.mockResolvedValue('put:ok');
  });
  afterEach(() => {
    page.destroy();
    plugin.remove();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('starts when the page opens, for any account that owns the TV', async () => {
    await open({ permissions: ['module:tv', 'tv:control'] });
    expect(started()).toEqual(['sala pc-sala']);
  });

  it('starts for the PC of a TV that did not accept it', async () => {
    const other = { ...PC, slug: 'pc-quarto' };
    await open({
      tv: { appOnly: undefined, agentSlug: 'pc-sala', permissionNeeded: true },
      pcs: [other, { ...PC, tvId: 'sala' }],
    });
    expect(started()).toEqual(['sala pc-sala']);
  });

  it.each<[string, Given]>([
    ['it is turned off by the parameter', { enabled: false }],
    ['the account does not see the TV', { permissions: [] }],
    ['somebody shared the TV', { tv: { isOwner: false } }],
    ['the TV is of another kind', { tv: { kind: 'android' } }],
    ['the PC of the TV works', { tv: { appOnly: undefined, agentSlug: 'pc-sala' } }],
    ['the PC of the TV is on another one', { tv: { away: true } }],
    ['the TV does not accept the phone', { status: { ...ON, needsPairing: true } }],
    ['the TV does not answer the phone', { status: { ...ON, reachable: false } }],
    ['the TV is off', { status: { ...ON, power: 'off' } }],
  ])('asks nothing when %s', async (_name, given) => {
    await open(given);
    expect(reachablePcs).not.toHaveBeenCalled();
    expect(started()).toEqual([]);
  });

  it.each<[string, Partial<AddPc>]>([
    ['is off', { online: false }],
    ['needs an update', { takesPermission: undefined }],
    ['is of somebody else', { shared: true }],
    ['drives another TV', { tvId: 'quarto' }],
  ])('leaves alone a PC that %s', async (_name, pc) => {
    await open({ pcs: [{ ...PC, ...pc }] });
    expect(started()).toEqual([]);
  });

  it('starts by itself when a PC comes back, with the page open', async () => {
    await open({ pcs: [{ ...PC, online: false }] });
    reachablePcs.mockResolvedValue([PC]);
    await settle(LOOK);
    expect(started()).toEqual(['sala pc-sala']);
  });

  it('goes to the next PC only when the one before could not begin', async () => {
    const pcs = [PC, { ...PC, slug: 'pc-b' }, { ...PC, slug: 'pc-c' }];
    access.startAlone.mockResolvedValueOnce('begin:offline').mockResolvedValueOnce('put:expired');
    await open({ pcs });
    expect(started()).toEqual(['sala pc-sala', 'sala pc-b']);
  });

  it('waits longer after each failure, also after a reload, and starts over when it works', async () => {
    access.startAlone.mockResolvedValue('begin:no_screen');
    await open();
    await settle(LOOK);
    expect(started()).toHaveLength(1);
    await settle(WAITS[0]);
    expect(started()).toHaveLength(2);
    await open();
    await settle(WAITS[0] * 2);
    expect(started()).toHaveLength(2);
    access.startAlone.mockResolvedValue('put:ok');
    const { until } = kept()['sala pc-sala'];
    while (started().length < 3 && Date.now() < until + LOOK) await settle(LOOK);
    expect(kept()).toMatchObject({ 'sala pc-sala': { fails: 0 } });
    await settle(LOOK);
    expect(started()).toHaveLength(3);
  });

  it('keeps no wait when a person is giving a permission', async () => {
    access.startAlone.mockResolvedValue(undefined);
    await open();
    expect(localStorage.getItem(handoverStorageKey('1'))).toBeNull();
  });

  it('a phone that was paired again does not wait', async () => {
    access.startAlone.mockResolvedValue('put:phone_permission_refused');
    await open();
    expect(started()).toHaveLength(1);
    plugin.state('n1', { ...ON, needsPairing: true });
    await settle();
    plugin.state('n1', ON);
    await settle();
    expect(started()).toHaveLength(2);
  });

  it('gives up when the account changes, and does nothing with the page closed', async () => {
    await open({ pcs: [] });
    signIn('2');
    await settle();
    expect(access.release).toHaveBeenCalledOnce();
    page.destroy();
    page = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    reachablePcs.mockClear();
    await settle(LOOK * 4);
    expect(reachablePcs).not.toHaveBeenCalled();
  });

  it('survives what it cannot read', async () => {
    localStorage.setItem(handoverStorageKey('1'), '{broken');
    await open();
    expect(started()).toHaveLength(1);
  });
});
