import { DestroyRef, EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { makeTv } from '../../tv-test-kit';
import { LivrePhoneStore } from '../../livre/data/livre-phone';
import { type AddRegistration, TvAddApi } from '../tv-add-api';
import { TvPrefs } from '../tv-prefs';
import { TvSelection, tvSelectedStorageKey } from '../tv-selection';
import { type FakeTvPlugin, createFakeTvPlugin, hashOf, nativeError } from './fake-tv-plugin';
import { PhoneTvAccount } from './phone-tv-account';
import { PhoneTvs, isPhoneTv, phoneTvsStorageKey } from './phone-tvs';
import { TV_SAME_QUESTION } from './tv-link-question';

const REGISTERED = makeTv('conta', {
  name: 'Sala',
  agentSlug: null,
  online: false,
  capabilities: [],
  appOnly: true,
});
const BODY = { name: 'Sala', family: 'android', deviceHash: hashOf('n1') };

const identify = (id: string) =>
  TestBed.inject(SessionState).setUser({
    id,
    email: `${id}@example.com`,
    displayName: id,
    role: 'owner',
  });

describe('PhoneTvAccount', () => {
  const register = vi.fn<(tv: object) => Promise<AddRegistration>>();
  const ask = vi.fn<(tv: { id: string }) => Promise<'same' | 'other' | null>>();
  const prefs = { move: vi.fn() };
  let plugin: FakeTvPlugin;
  let phones: PhoneTvs;
  let selection: TvSelection;
  let account: PhoneTvAccount;

  /** `known`: the list of the account; the TV only of this phone comes after it, in use. */
  const mount = async (known = [makeTv('casa')], link: string | null = null) => {
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: link }));
    localStorage.setItem(tvSelectedStorageKey('1'), JSON.stringify({ id: 'phone:n1' }));
    phones = TestBed.inject(PhoneTvs);
    selection = TestBed.inject(TvSelection);
    account = TestBed.inject(PhoneTvAccount);
    await phones.start();
    selection.setTvs([...known, ...phones.deviceTvs()]);
  };

  beforeEach(() => {
    localStorage.clear();
    register.mockReset().mockResolvedValue({ outcome: 'added', tv: REGISTERED });
    ask.mockReset().mockResolvedValue(null);
    prefs.move.mockReset();
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.tellsAccount();
    plugin.install();
    TestBed.configureTestingModule({
      providers: [
        { provide: TvAddApi, useValue: { register } },
        { provide: TvPrefs, useValue: prefs },
        { provide: TV_SAME_QUESTION, useValue: ask },
      ],
    });
    identify('1');
  });

  afterEach(() => {
    plugin.remove();
    Reflect.deleteProperty(navigator, 'locks');
    localStorage.clear();
  });

  it('keeps a TV only of this phone in the account, once and without a question', async () => {
    await mount();
    plugin.state('n1');
    await account.register();
    expect(plugin.accountHash).toHaveBeenCalledExactlyOnceWith({ id: 'n1', account: '1' });
    expect(register).toHaveBeenCalledExactlyOnceWith(BODY);
    expect(ask).not.toHaveBeenCalled();
    expect(phones.linkedTo('n1')).toBe('conta');
    expect(phones.deviceTvs()).toEqual([]);
    await account.register();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('the TV in use, its session and its screen go on, now as the TV of the account', async () => {
    await mount();
    plugin.state('n1');
    await account.register();
    expect(selection.tvId()).toBe('conta');
    expect(selection.tvs()?.map((tv) => tv.id)).toEqual(['casa', 'conta']);
    expect(phones.find('conta')?.status.reachable).toBe(true);
    expect(plugin.forget).not.toHaveBeenCalled();
    expect(prefs.move).toHaveBeenCalledExactlyOnceWith('phone:n1', 'conta', true);
    expect(isPhoneTv('conta')).toBe(true);
    // The next opening may have no internet.
    expect(selection.lastList().map((tv) => tv.id)).toContain('conta');
  });

  it('what this phone keeps of TV Livre goes along, and only that', async () => {
    await mount();
    const livre = TestBed.inject(LivrePhoneStore);
    livre.keep('phone:n1', { photo: 'AQID', changed: true });
    await account.register();
    expect([livre.photo('conta'), livre.changed('conta')]).toEqual(['AQID', true]);
    expect(livre.photo('phone:n1')).toBeNull();
  });

  it('a TV with nothing of TV Livre does not erase what this phone has of the known one', async () => {
    register.mockResolvedValue({ outcome: 'known', tvId: 'conta' });
    ask.mockResolvedValue('same');
    await mount([REGISTERED]);
    const livre = TestBed.inject(LivrePhoneStore);
    livre.keep('conta', { photo: 'AQID' });
    await account.register();
    expect(phones.linkedTo('n1')).toBe('conta');
    expect(livre.photo('conta')).toBe('AQID');
  });

  it('a known TV keeps its own things of TV Livre, and gets what it did not have', async () => {
    register.mockResolvedValue({ outcome: 'known', tvId: 'conta' });
    ask.mockResolvedValue('same');
    await mount([REGISTERED]);
    const livre = TestBed.inject(LivrePhoneStore);
    livre.keep('phone:n1', { photo: 'AQID', changed: true });
    livre.keep('conta', { photo: 'BAUG' });
    await account.register();
    expect([livre.photo('conta'), livre.changed('conta')]).toEqual(['BAUG', true]);
  });

  describe('without room for TV Livre of the other record', () => {
    let full: boolean;

    beforeEach(() => {
      full = true;
      const write = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (full && key.startsWith('uniover.tv.livre.') && key.endsWith('.conta')) {
          throw new DOMException('full', 'QuotaExceededError');
        }
        write.call(this, key, value);
      });
    });
    afterEach(() => vi.restoreAllMocks());

    it('a record joined on the server is whole, and the next list tries again', async () => {
      await mount();
      const livre = TestBed.inject(LivrePhoneStore);
      livre.keep('celular', { photo: 'AQID', changed: true });
      const list = [{ ...REGISTERED, joinedFrom: ['celular'] }];
      account.followJoined(list);
      expect([livre.photo('celular'), livre.changed('celular')]).toEqual(['AQID', true]);
      full = false;
      account.followJoined(list);
      expect([livre.photo('conta'), livre.changed('conta')]).toEqual(['AQID', true]);
      expect(livre.photo('celular')).toBeNull();
      // Handled: the same answer in another list does nothing more.
      prefs.move.mockClear();
      account.followJoined(list);
      expect(prefs.move).not.toHaveBeenCalled();
    });

    it('a TV that entered the account is whole, and another opening tries again', async () => {
      await mount();
      const livre = TestBed.inject(LivrePhoneStore);
      livre.keep('phone:n1', { photo: 'AQID', changed: true });
      await account.register();
      expect(phones.linkedTo('n1')).toBe('conta');
      expect([livre.photo('phone:n1'), livre.changed('phone:n1')]).toEqual(['AQID', true]);
      full = false;
      const opening = createEnvironmentInjector(
        [PhoneTvAccount],
        TestBed.inject(EnvironmentInjector),
      );
      opening.get(PhoneTvAccount).followJoined([REGISTERED]);
      expect([livre.photo('conta'), livre.changed('conta')]).toEqual(['AQID', true]);
      expect(livre.photo('phone:n1')).toBeNull();
      opening.destroy();
    });
  });

  it('the choice of another TV is not touched', async () => {
    await mount();
    selection.select('casa');
    await account.register();
    expect(selection.tvId()).toBe('casa');
    expect(phones.linkedTo('n1')).toBe('conta');
  });

  it('an older app, a TV without an identity and an app that fails change nothing', async () => {
    plugin.accountHash.mockRejectedValue(nativeError('no_identity'));
    await mount();
    await account.register();
    plugin.accountHash.mockResolvedValue({ hash: 'curto' });
    await account.register();
    expect(register).not.toHaveBeenCalled();
    expect(phones.deviceTvs()).toHaveLength(1);
    // The TV told it in a later session.
    plugin.accountHash.mockResolvedValue({ hash: hashOf('n1') });
    await account.register();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('an app that does not have the method is not asked', async () => {
    plugin.remove();
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.install();
    await mount();
    expect(phones.savesInAccount()).toBe(false);
    await account.register();
    expect(register).not.toHaveBeenCalled();
    expect(selection.tvId()).toBe('phone:n1');
  });

  it('without internet it waits, and the next list tries again', async () => {
    await mount();
    register.mockResolvedValueOnce({ outcome: 'later' });
    await account.register();
    expect(phones.linkedTo('n1')).toBeNull();
    await account.register();
    expect(register).toHaveBeenCalledTimes(2);
    expect(phones.linkedTo('n1')).toBe('conta');
  });

  it('a refusal leaves the TV as it was and is not repeated', async () => {
    await mount();
    register.mockResolvedValue({ outcome: 'refused' });
    await account.register();
    await account.register();
    expect(register).toHaveBeenCalledTimes(1);
    expect(phones.deviceTvs()).toHaveLength(1);
    expect(selection.tvId()).toBe('phone:n1');
  });

  it('does not keep a TV the person is still connecting', async () => {
    await mount();
    const release = account.hold('n1');
    await account.register();
    expect(register).not.toHaveBeenCalled();
    release();
    await account.register();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it('an answer that arrives in another account changes nothing in it', async () => {
    await mount();
    register.mockImplementation(async () => {
      identify('2');
      return { outcome: 'added', tv: REGISTERED };
    });
    await account.register();
    expect(localStorage.getItem(phoneTvsStorageKey('2'))).toBeNull();
    expect(prefs.move).not.toHaveBeenCalled();
  });

  describe('when the account already has this TV', () => {
    beforeEach(() => register.mockResolvedValue({ outcome: 'known', tvId: 'casa' }));

    it('yes: the phone is linked to it and nothing is created', async () => {
      await mount();
      ask.mockResolvedValue('same');
      await account.register();
      expect(ask.mock.calls[0][0].id).toBe('casa');
      expect(phones.linkedTo('n1')).toBe('casa');
      expect(selection.tvId()).toBe('casa');
      expect(selection.tvs()?.map((tv) => tv.id)).toEqual(['casa']);
      expect(register).toHaveBeenCalledTimes(1);
      // The TV of the account keeps its own layout.
      expect(prefs.move).toHaveBeenCalledWith('phone:n1', 'casa', false);
    });

    it('no: it is registered as another one, and the question does not come back', async () => {
      await mount();
      ask.mockResolvedValue('other');
      register.mockResolvedValueOnce({ outcome: 'known', tvId: 'casa' });
      register.mockResolvedValueOnce({ outcome: 'later' });
      register.mockResolvedValue({ outcome: 'added', tv: REGISTERED });
      await account.register();
      expect(register).toHaveBeenLastCalledWith({ ...BODY, separate: true });
      // The answer outlives a request that did not arrive.
      await account.register();
      expect(register).toHaveBeenCalledTimes(3);
      expect(register).toHaveBeenLastCalledWith({ ...BODY, separate: true });
      expect(ask).toHaveBeenCalledTimes(1);
      expect(phones.linkedTo('n1')).toBe('conta');
    });

    it('closed: asks again only when the person opens the list of TVs, once each time', async () => {
      await mount();
      await account.register();
      await account.register();
      expect(ask).toHaveBeenCalledTimes(1);
      expect(register).toHaveBeenCalledTimes(1);
      expect(phones.deviceTvs()).toHaveLength(1);
      const close = account.listOpened();
      await account.register();
      await account.register();
      expect(ask).toHaveBeenCalledTimes(2);
      close();
      await account.register();
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('says nothing when the list does not name that TV', async () => {
      await mount([]);
      await account.register();
      expect(ask).not.toHaveBeenCalled();
      expect(phones.deviceTvs()).toHaveLength(1);
    });

    it('asks nothing after the person left the remote', async () => {
      await mount();
      await account.register(() => false);
      expect(ask).not.toHaveBeenCalled();
      await account.register();
      expect(ask).toHaveBeenCalledTimes(1);
    });
  });

  describe('with two pages open', () => {
    /** A page of its own over the same device: the same storage and the same app. */
    const secondPage = async () => {
      const injector = createEnvironmentInjector(
        [PhoneTvs, TvSelection, PhoneTvAccount],
        TestBed.inject(EnvironmentInjector),
      );
      TestBed.inject(DestroyRef).onDestroy(() => injector.destroy());
      const page = {
        phones: injector.get(PhoneTvs),
        selection: injector.get(TvSelection),
        account: injector.get(PhoneTvAccount),
      };
      await page.phones.start();
      page.selection.setTvs([makeTv('casa'), ...page.phones.deviceTvs()]);
      return page;
    };

    it('registers it once, and both go on with the same TV', async () => {
      let last: Promise<unknown> = Promise.resolve();
      Object.defineProperty(navigator, 'locks', {
        configurable: true,
        value: {
          request: (_name: string, work: () => Promise<void>) => (last = last.then(work)),
        },
      });
      await mount();
      const other = await secondPage();
      await Promise.all([account.register(), other.account.register()]);
      expect(register).toHaveBeenCalledTimes(1);
      for (const page of [{ phones, selection }, other]) {
        expect(page.phones.linkedTo('n1')).toBe('conta');
        expect(page.selection.tvId()).toBe('conta');
      }
    });

    it('follows what the other page did', async () => {
      await mount();
      const livre = TestBed.inject(LivrePhoneStore);
      livre.keep('conta', { photo: 'AQID' });
      localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: 'conta' }));
      window.dispatchEvent(new StorageEvent('storage', { key: phoneTvsStorageKey('1') }));
      expect(phones.linkedTo('n1')).toBe('conta');
      expect(selection.tvId()).toBe('conta');
      expect(isPhoneTv('conta')).toBe(true);
      expect(plugin.forget).not.toHaveBeenCalled();
      // The other page already carried what this device keeps.
      expect(livre.photo('conta')).toBe('AQID');
    });

    it('asks nothing about a TV the other page registered meanwhile', async () => {
      await mount();
      register.mockImplementation(async () => {
        localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: 'casa' }));
        return { outcome: 'known', tvId: 'casa' };
      });
      await account.register();
      expect(ask).not.toHaveBeenCalled();
      expect(phones.linkedTo('n1')).toBe('casa');
    });
  });
});
