import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ApiProblem, networkProblem } from '../../../core/auth/api-problem';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcAvailability, type PcStatus } from '../../../core/modules/pc-availability';
import { SessionState } from '../../../core/session/session-state';
import { status } from '../pc-test-kit';
import { type PcAccess, PcShareApi, parsePcAccess } from './pc-share-api';
import { PC_SHARED_KEY, PcSharing } from './pc-sharing';

const OWN: PcAccess = {
  id: 'pc-own',
  name: 'Notebook',
  shared: false,
  ownerName: '',
  scopes: ['control'],
};
const DESK: PcAccess = {
  id: 'pc-desk',
  name: 'Mesa',
  shared: true,
  ownerName: 'Alice',
  scopes: ['control', 'screen'],
};
const CAPABILITIES = [
  'pc.key.v2',
  'pc.screen.v1',
  'pc.clipboard.v1',
  'pc.clipboard.read.v1',
  'pc.files.v1',
  'pc.power.lid.v1',
  'pc.power.schedule.v1',
];

describe('PcSharing', () => {
  const api = { list: vi.fn(), leave: vi.fn(), isGone: vi.fn() };
  const current = signal<PcStatus | null>(null);
  const refresh = vi.fn(() => Promise.resolve(true));
  const use = vi.fn(() => Promise.resolve(true));

  /** The state of the PC in use, with the computers of the account in its list. */
  const show = (inUse: PcAccess | null, ...pcs: PcAccess[]) =>
    current.set(
      status({
        available: inUse !== null,
        ...(inUse ? { agentId: inUse.id, name: inUse.name } : {}),
        ...(pcs.length > 0
          ? { pcs: pcs.map(({ id, name }) => ({ id, name, online: true, current: false })) }
          : {}),
      }),
    );
  const settle = async () => {
    for (let round = 0; round < 3; round++) {
      TestBed.tick();
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  const signIn = (id: string) =>
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@example.com`,
      displayName: id,
      role: 'guest',
    });
  const start = () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PcShareApi, useValue: api },
        {
          provide: PcAvailability,
          useFactory: () => {
            const choice = TestBed.inject(PcChoice);
            const inUse = () => choice.id() ?? current()?.agentId ?? null;
            return { status: current.asReadonly(), inUse, refresh, use };
          },
        },
      ],
    });
    signIn('bruno');
    return TestBed.inject(PcSharing);
  };

  beforeEach(() => {
    localStorage.clear();
    current.set(null);
    vi.clearAllMocks();
    api.list.mockResolvedValue([OWN, DESK]);
    api.leave.mockResolvedValue(undefined);
    api.isGone.mockResolvedValue(true);
  });
  afterEach(() => localStorage.clear());

  it('reads the list once for the own computer, and with every state for somebody else’s', async () => {
    start();
    show(OWN, OWN, DESK);
    await settle();
    show(OWN, OWN, DESK);
    await settle();
    expect(api.list).toHaveBeenCalledTimes(1);
    show(DESK, OWN, DESK);
    await settle();
    show(DESK, OWN, DESK);
    await settle();
    expect(api.list).toHaveBeenCalledTimes(3);
  });

  it('reads nothing with an API that does not identify the computers', async () => {
    start();
    show(OWN);
    await settle();
    expect(api.list).not.toHaveBeenCalled();
  });

  it('limits a shared computer to its scopes, and the own one to nothing', async () => {
    const sharing = start();
    show(OWN, OWN, DESK);
    await settle();
    expect(sharing.can('power')).toBe(true);
    expect(sharing.limit(CAPABILITIES)).toEqual(CAPABILITIES);

    show(DESK, OWN, DESK);
    await settle();
    expect([sharing.can('screen'), sharing.can('power')]).toEqual([true, false]);
    expect(sharing.limit(CAPABILITIES)).toEqual(['pc.key.v2', 'pc.screen.v1', 'pc.clipboard.v1']);
  });

  it.each([
    ['is still on its way', () => new Promise<PcAccess[]>(() => undefined)],
    ['fails', () => Promise.reject(networkProblem())],
  ])('takes the limits from the state while the list %s', async (_, list) => {
    api.list.mockImplementation(list);
    const sharing = start();
    const state = (shared: boolean, scopes: readonly string[]) =>
      status({
        agentId: DESK.id,
        name: DESK.name,
        pcs: [{ id: DESK.id, name: DESK.name, online: true, current: true, shared, scopes }],
      });
    current.set(state(true, ['control']));
    await settle();
    expect([sharing.can('screen'), sharing.can('power')]).toEqual([false, false]);
    expect(sharing.limit(CAPABILITIES)).toEqual(['pc.key.v2', 'pc.clipboard.v1']);

    current.set(state(true, ['control', 'power']));
    expect(sharing.can('power')).toBe(true);

    current.set(state(false, ['control']));
    expect(sharing.inUse()).toBeNull();
    expect(sharing.can('power')).toBe(true);
  });

  it('knows the limits before the first answer on the next visit, for that account only', async () => {
    const first = start();
    show(DESK, OWN, DESK);
    await settle();
    expect(first.can('power')).toBe(false);
    TestBed.resetTestingModule();
    api.list.mockReturnValue(new Promise(() => undefined));
    const next = start();
    expect(next.shared()).toEqual([DESK]);
    expect(next.can('power')).toBe(false);
    signIn('carla');
    expect(next.shared()).toEqual([]);
  });

  it('knows until when a computer was received before the first answer on the next visit', async () => {
    const until = '2027-01-10T12:00:00Z';
    api.list.mockResolvedValue([OWN, { ...DESK, until }]);
    start();
    show(DESK, OWN, DESK);
    await settle();
    TestBed.resetTestingModule();
    api.list.mockReturnValue(new Promise(() => undefined));
    expect(start().find(DESK.id)?.until).toBe(until);
  });

  it('says that the access ended when the API confirms it', async () => {
    const sharing = start();
    show(DESK, OWN, DESK);
    await settle();
    api.list.mockResolvedValue([OWN]);
    show(OWN, OWN);
    await settle();
    expect(api.isGone).toHaveBeenCalledWith(DESK.id);
    expect(sharing.ended()).toEqual({ what: 'pc', name: 'Mesa' });
    expect(localStorage.getItem(`${PC_SHARED_KEY}.bruno`)).toBeNull();
    sharing.dismissEnded();
    expect(sharing.ended()).toBeNull();
  });

  it('tells the next account of the tab nothing about the computer of the previous one', async () => {
    const sharing = start();
    show(DESK, OWN, DESK);
    await settle();
    TestBed.inject(SessionState).clear();
    current.set(null);
    await settle();
    signIn('carla');
    api.list.mockResolvedValue([OWN]);
    show(OWN, OWN);
    await settle();
    expect(api.isGone).not.toHaveBeenCalled();
    expect(sharing.ended()).toBeNull();
  });

  it('does not say it for a server that only does not know the computer yet', async () => {
    api.isGone.mockResolvedValue(false);
    const sharing = start();
    show(DESK, DESK);
    await settle();
    show(null);
    await settle();
    expect(sharing.ended()).toBeNull();
  });

  it('does not say it when the person only picked another computer', async () => {
    const sharing = start();
    show(DESK, OWN, DESK);
    await settle();
    show(OWN, OWN, DESK);
    await settle();
    expect(api.isGone).not.toHaveBeenCalled();
    expect(sharing.ended()).toBeNull();
  });

  it('gives a computer back with no notice, and lets go of the choice of it', async () => {
    const sharing = start();
    const choice = TestBed.inject(PcChoice);
    choice.choose(DESK);
    show(DESK, OWN, DESK);
    await settle();
    await sharing.leave(DESK.id);
    expect(api.leave).toHaveBeenCalledWith(DESK.id);
    expect(choice.id()).toBeNull();
    api.list.mockResolvedValue([OWN]);
    show(OWN, OWN);
    await settle();
    expect([sharing.ended(), choice.removed()]).toEqual([null, null]);
    expect(sharing.shared()).toEqual([]);
  });

  it('keeps the computer when giving it back fails', async () => {
    api.leave.mockRejectedValue(networkProblem());
    const sharing = start();
    show(DESK, OWN, DESK);
    await settle();
    await expect(sharing.leave(DESK.id)).rejects.toBeInstanceOf(ApiProblem);
    expect(sharing.shared()).toEqual([DESK]);
  });

  it('brings an accepted computer into use with its limits known', async () => {
    const sharing = start();
    await sharing.accepted({ pcId: DESK.id, name: 'Mesa', scopes: ['control'] }, 'Alice');
    expect(use).toHaveBeenCalledWith({ id: DESK.id, name: 'Mesa' });
    expect(sharing.find(DESK.id)).toEqual({ ...DESK, scopes: ['control'] });
  });
});

describe('parsePcAccess', () => {
  it('takes the control for granted and only the scopes it knows', () => {
    const pcs = [
      { agentId: 'a', name: 'Mesa', shared: true, ownerName: 'Alice', scopes: ['power', 'files'] },
      { agentId: 'b', name: 'Antigo' },
      { name: 'Sem id' },
    ];
    expect(parsePcAccess({ pcs })).toEqual([
      { id: 'a', name: 'Mesa', shared: true, ownerName: 'Alice', scopes: ['control', 'power'] },
      { id: 'b', name: 'Antigo', shared: false, ownerName: '', scopes: ['control'] },
    ]);
    expect(parsePcAccess(null)).toEqual([]);
  });

  it('reads until when a received computer is shared, and nothing when it has no end', () => {
    const until = '2027-01-10T12:00:00Z';
    const pc = { agentId: 'a', name: 'Mesa', shared: true, ownerName: 'Alice' };
    const pcs = [{ ...pc, until }, { ...pc, until: null }, pc];
    expect(parsePcAccess({ pcs }).map((item) => item.until)).toEqual([until, undefined, undefined]);
  });
});
