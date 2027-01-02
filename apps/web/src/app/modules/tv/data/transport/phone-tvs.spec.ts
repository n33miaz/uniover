import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { makeTv } from '../../tv-test-kit';
import { hiddenInfo } from '../tv-hidden';
import { parseTvs } from '../tv-types';
import { FakeTvPlugin, REACHABLE, createFakeTvPlugin, nativeError } from './fake-tv-plugin';
import {
  PHONE_ACCEPT_RESULT_MS,
  PHONE_POWER_ON_MS,
  PhoneTvs,
  isPhoneTv,
  phoneTvEndsStorageKey,
  phoneTvId,
  phoneTvsStorageKey,
} from './phone-tvs';

const identify = (id: string) =>
  TestBed.inject(SessionState).setUser({
    id,
    email: `${id}@example.com`,
    displayName: id,
    role: 'owner',
  });

describe('PhoneTvs', () => {
  let plugin: FakeTvPlugin;

  const create = async () => {
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    return phones;
  };

  beforeEach(() => {
    localStorage.clear();
    plugin = createFakeTvPlugin();
    plugin.install();
    identify('1');
  });

  afterEach(() => {
    plugin.remove();
    localStorage.clear();
  });

  it('is nothing in a browser and in an app without the plugin', async () => {
    plugin.remove();
    const phones = await create();
    expect(phones.available()).toBe(false);
    expect(phones.deviceTvs()).toEqual([]);
    expect(phones.find('casa')).toBeNull();
    expect(await phones.open('casa')).toBe(false);
  });

  it('expires each TV result without clearing another pending request', async () => {
    plugin.has('n1');
    const phones = await create();
    vi.useFakeTimers();
    try {
      plugin.acceptance({ id: 'n1', phase: 'waiting' });
      plugin.acceptance({ id: 'n2', phase: 'refused' });
      expect(phones.acceptance('n1')?.phase).toBe('waiting');
      expect(phones.acceptance('n2')?.phase).toBe('refused');
      plugin.acceptance({ id: 'n1', phase: 'accepted' });
      expect(phones.acceptance('n1')?.phase).toBe('accepted');
      plugin.acceptance({ id: 'n1', phase: 'waiting' });
      vi.advanceTimersByTime(PHONE_ACCEPT_RESULT_MS);
      expect(phones.acceptance('n1')?.phase).toBe('waiting');
      expect(phones.acceptance('n2')).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is nothing when the app refuses the page', async () => {
    plugin.info.mockRejectedValue(nativeError('origin'));
    expect((await create()).available()).toBe(false);
  });

  it('asks again for a list the app could not read, without losing the phone', async () => {
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: null }));
    plugin.has('n1');
    plugin.list.mockRejectedValueOnce(nativeError('failed'));
    const phones = await create();
    expect(phones.available()).toBe(true);
    expect(phones.unread()).toBe(true);
    expect(phones.deviceTvs()).toEqual([]);
    await Promise.all([phones.start(), phones.start()]);
    expect(phones.unread()).toBe(false);
    expect(phones.deviceTvs()).toHaveLength(1);
    await phones.start();
    expect(plugin.list).toHaveBeenCalledTimes(2);
    expect(plugin.info).toHaveBeenCalledTimes(1);
  });

  it('lists a TV paired only here, for the account that paired it', async () => {
    plugin.has('n1');
    const phones = await create();
    expect(phones.deviceTvs()).toEqual([]);
    await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, null);
    expect(phones.deviceTvs()).toMatchObject([
      { id: 'phone:n1', name: 'Sala', kind: 'android', online: false, agentSlug: null },
    ]);
    identify('2');
    expect(phones.deviceTvs()).toEqual([]);
    identify('1');
    expect(phones.deviceTvs()).toHaveLength(1);
  });

  it('links a TV to one of the account, which then is not listed twice', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, 'casa');
    expect(phones.deviceTvs()).toEqual([]);
    expect(phones.find('casa')?.nativeId).toBe('n1');
    // Pairing the same TV again keeps the link.
    await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, null);
    expect(phones.find('casa')?.nativeId).toBe('n1');
  });

  it.each([
    ['another certificate and no confirmation', 'n2', false, 1, 'n1', ['n2']],
    ['another certificate, confirmed', 'n2', true, 1, 'n2', ['n1']],
    ['the saved certificate', 'n1', false, 0, 'n1', []],
  ])('a renewed TV with %s', async (_, id, yes, asked, kept, forgotten) => {
    plugin.has('n1');
    plugin.has('n2');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, 'casa');
    const confirm = vi.fn().mockResolvedValue(yes);
    const tv = { id, family: 'android', name: 'Sala' };
    const answer = await phones.replace(phones.find('casa')!, tv, confirm);
    expect(answer).toBe(kept === id ? 'casa' : null);
    expect(confirm).toHaveBeenCalledTimes(asked);
    expect(phones.linked()).toEqual({ [kept]: 'casa' });
    expect([...new Set(plugin.forget.mock.calls.map(([{ id }]) => id))]).toEqual(forgotten);
  });

  const OTHER = { id: 'n2', family: 'android', name: 'Sala' };
  const saved = async () => {
    plugin.has('n1');
    plugin.has('n2');
    const phones = await create();
    await phones.keep({ ...OTHER, id: 'n1' }, 'casa');
    return phones;
  };

  it('keeps nothing of another device over a saved pairing without a confirmation', async () => {
    const phones = await saved();
    expect(await phones.keep(OTHER, 'casa')).toBe(false);
    expect(phones.linked()).toEqual({ n1: 'casa' });
    expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n2' });
  });

  it('keeps another device over a saved pairing once the person confirms', async () => {
    const phones = await saved();
    expect(await phones.keep(OTHER, 'casa', () => Promise.resolve(true))).toBe(true);
    expect(phones.linked()).toEqual({ n2: 'casa' });
    expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
  });

  it('moves another device over a saved pairing only with proof', async () => {
    const phones = await saved();
    await phones.keep(OTHER, null);
    expect(phones.move('n2', 'casa')).toBe(false);
    expect(phones.linked()).toEqual({ n1: 'casa', n2: null });
    expect(plugin.forget).not.toHaveBeenCalled();
    expect(phones.move('n2', 'casa', true)).toBe(true);
    expect(phones.linked()).toEqual({ n2: 'casa' });
  });

  it('never joins two TVs by the name', async () => {
    plugin.has('n1', 'TV casa');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: 'TV casa' }, null);
    phones.reconcile([makeTv('casa')]);
    expect(phones.find('casa')).toBeNull();
    expect(phones.deviceTvs()).toHaveLength(1);
  });

  it('forgets a linked TV the account can no longer see, and only that one', async () => {
    plugin.has('n1');
    plugin.has('n2');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    await phones.keep({ id: 'n2', family: 'android', name: null }, null);
    phones.reconcile([makeTv('casa')]);
    expect(plugin.forget).not.toHaveBeenCalled();
    phones.reconcile([makeTv('outra')]);
    expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    expect(phones.find('casa')).toBeNull();
    expect(phones.deviceTvs()).toHaveLength(1);
  });

  describe('with a TV that another account of this phone also paired', () => {
    const TV = { id: 'n1', family: 'android', name: 'Sala' };
    const shared = async (theirs: string | null = 'praia') => {
      localStorage.setItem(phoneTvsStorageKey('2'), JSON.stringify({ n1: theirs }));
      plugin.has('n1');
      plugin.has('n2');
      const phones = await create();
      await phones.keep(TV, 'casa');
      return phones;
    };

    it.each([
      ['left the list', (phones: PhoneTvs) => phones.reconcile([makeTv('outra')])],
      [
        'was shared until now',
        (phones: PhoneTvs) =>
          phones.reconcile([{ ...makeTv('casa'), until: new Date(0).toISOString() }]),
      ],
      ['gave its place', (phones: PhoneTvs) => phones.move('n2', 'casa', true)],
      [
        'was replaced',
        (phones: PhoneTvs) =>
          phones.replace(phones.find('casa')!, { ...TV, id: 'n2' }, () => Promise.resolve(true)),
      ],
    ])('keeps its permission when the one of this account %s', async (_, leave) => {
      const phones = await shared();
      await leave(phones);
      await vi.waitFor(() => expect(phones.linked()).not.toHaveProperty('n1'));
      expect(plugin.forget).not.toHaveBeenCalled();
      expect(phones.find('casa')?.nativeId).not.toBe('n1');
      identify('2');
      expect(phones.find('praia')?.nativeId).toBe('n1');
    });

    it('keeps one that is only of the phone in the other account', async () => {
      const phones = await shared(null);
      phones.reconcile([]);
      expect(plugin.forget).not.toHaveBeenCalled();
      identify('2');
      expect(phones.deviceTvs()).toHaveLength(1);
    });

    it('forgets it when the last account leaves it', async () => {
      const phones = await shared();
      phones.reconcile([]);
      identify('2');
      phones.reconcile([]);
      expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    });

    it('keeps it when a pairing that was not saved is discarded', async () => {
      plugin.has('n1');
      localStorage.setItem(phoneTvsStorageKey('2'), JSON.stringify({ n1: 'praia' }));
      const phones = await create();
      phones.discard('n1');
      // The pairing began in an account that is no longer the one in use.
      identify('2');
      phones.discard('n1', '1');
      phones.discard('n1', null);
      expect(plugin.forget).not.toHaveBeenCalled();
      expect(phones.find('praia')?.nativeId).toBe('n1');
      phones.discard('n2', '1');
      expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n2' });
    });
  });

  describe('with a record joined to the TV of a PC', () => {
    const stored = () => JSON.parse(localStorage.getItem(phoneTvsStorageKey('1'))!) as unknown;
    const list = (joined: unknown = [{ id: 'celular', tvId: 'pc' }]) =>
      parseTvs({ items: [makeTv('casa'), makeTv('pc')], joined })!;
    const linked = async (links: Record<string, string | null>) => {
      localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify(links));
      for (const id of Object.keys(links)) plugin.has(id);
      return create();
    };

    it('moves the link in one write, and the app forgets nothing', async () => {
      const phones = await linked({ n1: 'celular' });
      const write = vi.spyOn(Storage.prototype, 'setItem');
      try {
        phones.reconcile(list());
        const links = write.mock.calls.filter(([key]) => key === phoneTvsStorageKey('1'));
        expect(links).toEqual([[phoneTvsStorageKey('1'), JSON.stringify({ n1: 'pc' })]]);
      } finally {
        write.mockRestore();
      }
      expect(phones.find('pc')?.nativeId).toBe('n1');
      expect(phones.find('celular')).toBeNull();
      expect(plugin.forget).not.toHaveBeenCalled();
    });

    it('moves it even when the list was asked for before the link', async () => {
      const phones = await linked({ n1: 'celular' });
      phones.reconcile(list(), {});
      expect(phones.linkedTo('n1')).toBe('pc');
    });

    it('is finished by the next visit when the page dies between the read and the write', async () => {
      const first = await linked({ n1: 'celular' });
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('killed');
      });
      first.reconcile(list());
      write.mockRestore();
      expect(stored()).toEqual({ n1: 'celular' });
      expect(plugin.forget).not.toHaveBeenCalled();

      TestBed.resetTestingModule();
      identify('1');
      const next = await create();
      expect(next.linkedTo('n1')).toBe('celular');
      next.reconcile(list());
      expect(stored()).toEqual({ n1: 'pc' });
      expect(next.find('pc')?.nativeId).toBe('n1');
      expect(plugin.forget).not.toHaveBeenCalled();
    });

    it.each([
      ['the one of the PC is newer', { n1: 'celular', n2: 'pc' }, 'n2'],
      ['the one of the phone is newer', { n2: 'pc', n1: 'celular' }, 'n1'],
    ])('keeps both pairings, and the newer one controls: %s', async (_, links, newer) => {
      const phones = await linked(links);
      phones.reconcile(list());
      phones.reconcile(list());
      expect(phones.find('pc')?.nativeId).toBe(newer);
      expect(stored()).toEqual({ n1: 'pc', n2: 'pc' });
      expect(plugin.forget).not.toHaveBeenCalled();
      expect(phones.deviceTvs()).toEqual([]);
      plugin.state(newer);
      expect(phones.reached()['pc']).toMatchObject({ online: true });
    });

    it('takes a pairing made again as the newer one', async () => {
      const phones = await linked({ n1: 'celular', n2: 'pc' });
      await phones.keep({ id: 'n1', family: 'android', name: null }, null);
      phones.reconcile(list());
      expect(phones.find('pc')?.nativeId).toBe('n1');
    });

    it('forgets both when the account can no longer see that TV', async () => {
      const phones = await linked({ n1: 'celular', n2: 'pc' });
      phones.reconcile(list());
      phones.reconcile([makeTv('casa')]);
      expect(plugin.forget.mock.calls.map(([{ id }]) => id).sort()).toEqual(['n1', 'n2']);
      expect(stored()).toEqual({});
    });

    it('ignores a record it does not know, and one that became a TV out of the list', async () => {
      const phones = await linked({ n1: 'casa', n2: null });
      phones.reconcile(
        list([
          { id: 'desconhecida', tvId: 'pc' },
          { id: 'casa', tvId: 'fora' },
          { id: 7, tvId: 'pc' },
          null,
        ]),
      );
      phones.reconcile(list('nada'));
      expect(stored()).toEqual({ n1: 'casa', n2: null });
      expect(plugin.forget).not.toHaveBeenCalled();
    });
  });

  it('follows what the TV tells', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    plugin.state('n1', { volume: 30, app: 'com.example.app' });
    expect(phones.find('casa')?.status).toMatchObject({ reachable: true, volume: 30 });
    plugin.state('n1', { reachable: false, needsPairing: true });
    expect(phones.find('casa')?.status).toMatchObject({ reachable: false, needsPairing: true });
  });

  it('tells a TV that only went silent from one that reported standby', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    const tv = makeTv('casa', { appOnly: true, agentSlug: null, link: 'tv_unresponsive' });
    const title = () => hiddenInfo(tv, true, phones.find('casa')?.status).title;

    plugin.state('n1');
    expect(phones.find('casa')?.status.reachable).toBe(true);
    plugin.state('n1', { reachable: false, power: 'off', mode: 'off' });
    expect(title()).toBe('Sem resposta');

    plugin.state('n1', { power: 'off', mode: 'standby' });
    expect(title()).toBe('Desligada');
  });

  it('waits for a request to turn the TV on longer than the app takes to give up', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    vi.useFakeTimers();
    try {
      plugin.wake.mockImplementation(
        () => new Promise((done) => setTimeout(() => done({ ...REACHABLE, turnOn: 'on' }), 90_000)),
      );
      const asked = phones.turnOn('casa');
      await vi.advanceTimersByTimeAsync(90_000);
      expect(await asked).toEqual({ kind: 'android', result: 'on' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not tell a request that got no answer in time from one that may have worked', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    vi.useFakeTimers();
    try {
      plugin.wake.mockReturnValue(new Promise(() => undefined));
      const asked = phones.turnOn('casa');
      await vi.advanceTimersByTimeAsync(PHONE_POWER_ON_MS);
      expect(await asked).toEqual({ kind: 'android', result: 'uncertain' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks the app once while a TV is being turned on, and asks again after it', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    let answer!: (status: typeof REACHABLE) => void;
    plugin.wake.mockReturnValueOnce(new Promise((done) => (answer = done)));
    const all = [phones.turnOn('casa'), phones.open('casa'), phones.turnOn('casa')];
    expect(plugin.wake).toHaveBeenCalledTimes(1);
    answer({ ...REACHABLE, turnOn: 'on' });
    const on = { kind: 'android', result: 'on' };
    expect(await Promise.all(all)).toEqual([on, true, on]);
    await phones.open('casa');
    expect(plugin.wake).toHaveBeenCalledTimes(2);
  });

  it('opens the session and remembers why it could not', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    expect(await phones.open('casa')).toBe(true);
    expect(plugin.wake).toHaveBeenCalledWith({ id: 'n1', power: false });
    plugin.wake.mockRejectedValue(nativeError('permission'));
    expect(await phones.turnOn('casa')).toEqual({ kind: 'android', result: 'permission' });
    expect(phones.reaches('casa')).toBe(false);
    expect(plugin.wake).toHaveBeenLastCalledWith({ id: 'n1', power: true });
    expect(phones.find('casa')?.status).toMatchObject({ reachable: false, needsPermission: true });
    plugin.wake.mockRejectedValue(nativeError('not_paired'));
    await phones.open('casa');
    expect(phones.find('casa')?.status).toMatchObject({
      needsPairing: true,
      needsPermission: false,
    });
  });

  describe('with a TV shared until an instant', () => {
    const NOW = Date.parse('2027-01-10T12:00:00Z');
    const after = (ms: number) => new Date(NOW + ms).toISOString();

    beforeEach(() => vi.useFakeTimers({ now: NOW }));
    afterEach(() => vi.useRealTimers());

    const linkedTo = async (account: Parameters<PhoneTvs['reconcile']>[0]) => {
      plugin.has('n1');
      const phones = await create();
      await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
      phones.reconcile(account);
      return phones;
    };

    it('stops using it at that instant, and the app forgets it', async () => {
      const phones = await linkedTo([{ ...makeTv('casa'), until: after(60_000) }]);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(phones.find('casa')?.nativeId).toBe('n1');
      expect(plugin.forget).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(phones.find('casa')).toBeNull();
      expect(phones.linkedTo('n1')).toBeNull();
      expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
      expect(await phones.open('casa')).toBe(false);
    });

    it('keeps the end that comes in the list of the server', async () => {
      const list = (until: unknown) => parseTvs({ items: [{ ...makeTv('casa'), until }] })!;
      const phones = await linkedTo(list(after(60_000)));
      const stored = () => localStorage.getItem(phoneTvEndsStorageKey('1'));
      expect(stored()).toBe(JSON.stringify({ casa: NOW + 60_000 }));
      vi.setSystemTime(NOW + 60_000);
      expect(phones.find('casa')).toBeNull();
      for (const notADate of ['amanhã', '', 60_000, null]) {
        phones.reconcile(list(after(60_000)));
        phones.reconcile(list(notADate));
        expect(stored()).toBe('{}');
        expect(phones.find('casa')).not.toBeNull();
      }
    });

    it('does not use it after the end even before its timer runs', async () => {
      const phones = await linkedTo([{ ...makeTv('casa'), until: after(60_000) }]);
      vi.setSystemTime(NOW + 60_000);
      expect(phones.find('casa')).toBeNull();
      expect(await phones.open('casa')).toBe(false);
      expect(plugin.wake).not.toHaveBeenCalled();
    });

    it('follows a new end, and one that was taken away', async () => {
      const phones = await linkedTo([{ ...makeTv('casa'), until: after(60_000) }]);
      phones.reconcile([{ ...makeTv('casa'), until: after(120_000) }]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(phones.find('casa')).not.toBeNull();
      phones.reconcile([makeTv('casa')]);
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(phones.find('casa')).not.toBeNull();
      expect(plugin.forget).not.toHaveBeenCalled();
    });

    it('waits for an end further than a timer can count', async () => {
      const days = 86_400_000;
      const phones = await linkedTo([{ ...makeTv('casa'), until: after(40 * days) }]);
      await vi.advanceTimersByTimeAsync(39 * days);
      expect(phones.find('casa')).not.toBeNull();
      await vi.advanceTimersByTimeAsync(days);
      expect(phones.find('casa')).toBeNull();
      expect(plugin.forget).toHaveBeenCalledOnce();
    });

    it('knows the end in a page that opens after it with no server', async () => {
      localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: 'casa' }));
      localStorage.setItem(phoneTvEndsStorageKey('1'), JSON.stringify({ casa: NOW - 1 }));
      plugin.has('n1');
      const phones = await create();
      expect(phones.find('casa')).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    });
  });

  it('ignores a family this page does not know', async () => {
    plugin.has('n1', 'Outra', 'futura');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'futura', name: 'Outra' }, null);
    expect(phones.deviceTvs()).toEqual([]);
  });

  it('tells its ids from the ones of the account', () => {
    expect(isPhoneTv(phoneTvId('n1'))).toBe(true);
    expect(isPhoneTv('casa')).toBe(false);
    expect(isPhoneTv(null)).toBe(false);
  });
});
