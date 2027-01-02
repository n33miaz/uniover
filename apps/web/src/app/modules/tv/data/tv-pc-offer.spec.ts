import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { makeTv } from '../tv-test-kit';
import { type FakeTvPlugin, createFakeTvPlugin } from './transport/fake-tv-plugin';
import { PhoneTvs } from './transport/phone-tvs';
import { TvAddApi } from './tv-add-api';
import { TvPcOffer, pcOfferStorageKey } from './tv-pc-offer';
import { TvSelection } from './tv-selection';
import type { TvSummary } from './tv-types';

const PC = { slug: 'pc-sala', name: 'Notebook', online: true };
const SALA = makeTv('sala', { kind: 'samsung', appOnly: true, agentSlug: null, isOwner: true });

interface Given {
  readonly tv?: Partial<TvSummary>;
  readonly version?: number;
  readonly method?: boolean;
  readonly app?: boolean;
  readonly linked?: boolean;
  readonly needsPairing?: boolean;
  readonly pcs?: readonly object[];
  readonly permissions?: readonly string[];
}

describe('TvPcOffer', () => {
  const reachablePcs = vi.fn();
  let plugin: FakeTvPlugin;
  let offer: TvPcOffer;

  const settle = async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    TestBed.tick();
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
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
    reachablePcs.mockReset().mockResolvedValue(given.pcs ?? [PC]);
    plugin = createFakeTvPlugin();
    if (given.method !== false) plugin.givesPermission(given.version);
    plugin.has('n1', 'Sala', 'samsung');
    if (given.app !== false) plugin.install();
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: TvAddApi, useValue: { reachablePcs } }],
    });
    signIn('1', given.permissions);
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    if (given.linked !== false) phones.move('n1', 'sala');
    if (given.needsPairing) plugin.state('n1', { reachable: false, needsPairing: true });
    TestBed.inject(TvSelection).setTvs([{ ...SALA, ...given.tv }]);
    offer = TestBed.inject(TvPcOffer);
    await settle();
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    plugin.remove();
    localStorage.clear();
  });

  it('offers the PCs that are on, the shared ones included', async () => {
    const shared = { ...PC, slug: 'pc-dado', shared: true, inUse: true };
    await open({ pcs: [PC, { ...PC, slug: 'pc-off', online: false }, shared] });
    expect(offer.pcs()).toEqual([PC, shared]);
    expect([offer.ready(), offer.line()]).toEqual([true, true]);
  });

  it('is for any account that owns the TV, and not only for the administrator', async () => {
    await open({ permissions: ['module:tv', 'tv:control'] });
    expect(offer.ready()).toBe(true);
  });

  it.each<[string, Given]>([
    ['a browser', { app: false }],
    ['an older app', { version: 2 }],
    ['an app without the method', { method: false }],
    ['a TV somebody shared', { tv: { isOwner: false } }],
    ['a TV the API says nothing about', { tv: { isOwner: undefined } }],
    ['another kind of TV', { tv: { kind: 'android' } }],
    ['a TV that has a PC', { tv: { appOnly: undefined, agentSlug: 'pc-sala' } }],
    ['a TV whose PC is on another one', { tv: { away: true } }],
    ['a TV this phone did not pair', { linked: false }],
    ['a TV that no longer accepts this phone', { needsPairing: true }],
    ['an account without the TV', { permissions: [] }],
  ])('offers nothing, and asks nothing, in %s', async (_name, given) => {
    await open(given);
    expect([offer.ready(), offer.line()]).toEqual([false, false]);
    expect(reachablePcs).not.toHaveBeenCalled();
  });

  it.each<[string, readonly object[]]>([
    ['no PC', []],
    ['every PC off', [{ ...PC, online: false }]],
  ])('offers nothing with %s, until one is on', async (_name, pcs) => {
    await open({ pcs });
    expect(offer.ready()).toBe(false);
    reachablePcs.mockResolvedValue([PC]);
    await offer.refresh();
    expect(offer.ready()).toBe(true);
  });

  it('keeps what it knew when a read fails', async () => {
    await open();
    reachablePcs.mockRejectedValue(new Error('x'));
    await offer.refresh();
    expect(offer.pcs()).toEqual([PC]);
  });

  it('keeps the line away for that TV after the person settled it, also after a reload', async () => {
    await open();
    offer.settle('sala');
    expect([offer.ready(), offer.line()]).toEqual([true, false]);
    await open();
    expect(offer.line()).toBe(false);
    signIn('2');
    TestBed.inject(PhoneTvs).move('n1', 'sala');
    TestBed.inject(TvSelection).setTvs([SALA]);
    await settle();
    expect(offer.line()).toBe(true);
  });

  it('starts over when what was kept is not a list', async () => {
    localStorage.setItem(pcOfferStorageKey('1'), '{broken');
    await open();
    expect(offer.line()).toBe(true);
  });
});
