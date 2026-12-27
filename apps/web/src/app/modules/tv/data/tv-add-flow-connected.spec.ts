import { makeTv } from '../tv-test-kit';
import type { PhoneTvs } from './transport/phone-tvs';
import { phoneTvId } from './transport/phone-tvs';
import { AddFoundTv, AddPc, PHONE_PC } from './tv-add-api';
import { TvAddConnected } from './tv-add-flow-connected';
import { StepTimeout } from './tv-add-flow-switch';
import type { TvSummary } from './tv-types';

describe('tv add connected', () => {
  const PC: AddPc = { slug: 'pc', name: 'PC', online: true };
  const PHONE: AddPc = { slug: PHONE_PC, name: 'Phone', online: true };
  const ANDROID: AddFoundTv = { id: 'a1', kind: 'android', name: 'Sala', controlled: true };
  const SAMSUNG: AddFoundTv = { ...ANDROID, id: 's1', kind: 'samsung' };
  const ROKU: AddFoundTv = { ...ANDROID, id: 'r1', kind: 'roku' };

  function setup(tvs: TvSummary[] | null = [makeTv('casa', { agentSlug: 'pc' })]) {
    const api = {
      permissionNeeded: vi.fn((): Promise<boolean | null> => Promise.resolve(false)),
      notPaired: vi.fn((): Promise<boolean> => Promise.resolve(false)),
    };
    const list = { now: tvs };
    const refreshTvs = vi.fn(() => Promise.resolve());
    const paired: Record<string, { status: { needsPairing: boolean } }> = {};
    const linkedTo = vi.fn((): string | null => null);
    const pending = vi.fn(() => false);
    const limits = { waitMs: 1000 };
    const connected = new TvAddConnected(
      api,
      { tvs: () => list.now, refreshTvs } as unknown as ConstructorParameters<
        typeof TvAddConnected
      >[1],
      { find: (id: string) => paired[id] ?? null, linkedTo } as unknown as PhoneTvs,
      limits,
      pending,
    );
    return { connected, api, list, refreshTvs, paired, linkedTo, pending, limits };
  }

  it('leaves out only the TV proved to be connected, in the order of the search', async () => {
    const { connected, api } = setup();
    const other = { ...ANDROID, id: 'a2', controlled: false };
    const last = { ...other, id: 'a3' };
    await expect(connected.without(PC, [other, ANDROID, last])).resolves.toEqual([other, last]);
    expect(api.notPaired).toHaveBeenCalledExactlyOnceWith('casa');
  });

  it('keeps a TV that forgot the PC, is not listed or could not be read', async () => {
    const { connected, api } = setup();
    api.notPaired.mockResolvedValueOnce(true);
    await expect(connected.without(PC, [ANDROID])).resolves.toEqual([ANDROID]);
    api.permissionNeeded.mockResolvedValueOnce(null);
    await expect(connected.without(PC, [SAMSUNG])).resolves.toEqual([SAMSUNG]);
    api.notPaired.mockRejectedValueOnce(new Error('unread'));
    await expect(connected.without(PC, [ANDROID])).resolves.toEqual([ANDROID]);
  });

  it('keeps a TV created or switched to in this flow, without asking the API', async () => {
    const { connected, api, pending } = setup();
    pending.mockReturnValue(true);
    await expect(connected.without(PC, [ANDROID])).resolves.toEqual([ANDROID]);
    expect(pending).toHaveBeenCalledWith('pc', 'a1');
    expect(api.notPaired).not.toHaveBeenCalled();
  });

  it('reads the TVs of the account first when nobody did', async () => {
    const { connected, list, refreshTvs } = setup(null);
    refreshTvs.mockImplementation(() => {
      list.now = [makeTv('casa', { agentSlug: 'pc' })];
      return Promise.resolve();
    });
    await expect(connected.without(PC, [ANDROID])).resolves.toEqual([]);
    expect(refreshTvs).toHaveBeenCalledTimes(1);

    const unread = setup(null);
    unread.refreshTvs.mockRejectedValue(new Error('unread'));
    await expect(unread.connected.without(PC, [ANDROID])).resolves.toEqual([ANDROID]);
  });

  it('counts a TV of this phone only while its pairing holds', async () => {
    const { connected, paired, linkedTo } = setup();
    expect(connected.onPhone('a1')).toBe(false);
    paired[phoneTvId('a1')] = { status: { needsPairing: false } };
    await expect(connected.without(PHONE, [ANDROID, SAMSUNG])).resolves.toEqual([SAMSUNG]);

    paired['casa'] = { status: { needsPairing: true } };
    linkedTo.mockReturnValue('casa');
    expect(connected.onPhone('a1')).toBe(false);
  });

  it('tells the TV of a PC, and none for a shared one', () => {
    const { connected } = setup();
    expect(connected.tvOf(PC)).toBe('casa');
    expect(connected.tvOf({ ...PC, tvId: 'own' })).toBe('own');
    expect(connected.tvOf({ ...PC, slug: 'other' })).toBeUndefined();
    expect(connected.tvOf({ ...PC, tvId: 'own', shared: true })).toBeUndefined();
  });

  it('asks what each kind can forget, with the limit of the moment', async () => {
    const { connected, api, limits } = setup();
    await expect(connected.forgot('casa', ROKU.kind)).resolves.toBe(false);
    expect(api.permissionNeeded).not.toHaveBeenCalled();
    expect(api.notPaired).not.toHaveBeenCalled();

    api.permissionNeeded.mockResolvedValueOnce(true);
    await expect(connected.forgot('casa', 'samsung')).resolves.toBe(true);

    limits.waitMs = 1;
    api.notPaired.mockReturnValueOnce(new Promise(() => undefined));
    await expect(connected.forgot('casa', 'android')).rejects.toBeInstanceOf(StepTimeout);
  });
});
