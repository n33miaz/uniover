import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../../core/session/session-state';
import { makeTv } from '../../tv-test-kit';
import { FakeTvPlugin, createFakeTvPlugin, nativeError } from './fake-tv-plugin';
import { PhoneTvs, isPhoneTv, phoneTvId, phoneTvsStorageKey } from './phone-tvs';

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

  it('follows what the TV tells', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    plugin.state('n1', { volume: 30, app: 'com.example.app' });
    expect(phones.find('casa')?.status).toMatchObject({ reachable: true, volume: 30 });
    plugin.state('n1', { reachable: false, needsPairing: true });
    expect(phones.find('casa')?.status).toMatchObject({ reachable: false, needsPairing: true });
  });

  it('opens the session and remembers why it could not', async () => {
    plugin.has('n1');
    const phones = await create();
    await phones.keep({ id: 'n1', family: 'android', name: null }, 'casa');
    expect(await phones.open('casa')).toBe(true);
    expect(plugin.wake).toHaveBeenCalledWith({ id: 'n1', power: false });
    plugin.wake.mockRejectedValue(nativeError('permission'));
    expect(await phones.open('casa', true)).toBe(false);
    expect(plugin.wake).toHaveBeenLastCalledWith({ id: 'n1', power: true });
    expect(phones.find('casa')?.status).toMatchObject({ reachable: false, needsPermission: true });
    plugin.wake.mockRejectedValue(nativeError('not_paired'));
    await phones.open('casa');
    expect(phones.find('casa')?.status).toMatchObject({
      needsPairing: true,
      needsPermission: false,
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
