import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import { HOT, makeTv } from '../tv-test-kit';
import { type FakeTvPlugin, createFakeTvPlugin, nativeError } from './transport/fake-tv-plugin';
import { PhoneTvs } from './transport/phone-tvs';
import { TvAdbPermission } from './tv-adb-permission';
import { TvApi } from './tv-api';
import { TvSelection } from './tv-selection';

describe('TvAdbPermission with a TV the phone carries', () => {
  const api = { refreshShortcuts: vi.fn(), rebindAdb: vi.fn(), state: vi.fn() };
  const leases = { hold: vi.fn() };
  let plugin: FakeTvPlugin;
  let permission: TvAdbPermission;
  let answer: { ok: () => void; fail: (code: string) => void };

  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
    TestBed.tick();
  };

  beforeEach(async () => {
    localStorage.clear();
    for (const fn of [api.refreshShortcuts, api.rebindAdb, leases.hold]) fn.mockReset();
    api.state.mockReset().mockResolvedValue(HOT);
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.install();
    plugin.allowAdb.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          answer = { ok: () => resolve({}), fail: (code) => reject(nativeError(code)) };
        }),
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: TvPromptLease, useValue: leases },
        { provide: WAIT_FOR_PAINT, useValue: () => Promise.resolve() },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
    const phones = TestBed.inject(PhoneTvs);
    await phones.start();
    await phones.keep({ id: 'n1', family: 'android', name: 'Sala' }, 'casa');
    TestBed.inject(TvSelection).setTvs([makeTv('casa', { isDefault: true }), makeTv('outra')]);
    plugin.state('n1', { adb: 'missing' });
    permission = TestBed.inject(TvAdbPermission);
    permission.attach();
    TestBed.tick();
  });

  afterEach(() => {
    permission.detach();
    plugin.remove();
    localStorage.clear();
  });

  it('tells the state of the phone only while it reaches a TV that has something to ask', () => {
    expect(permission.phone()).toBe('missing');
    plugin.state('n1', { adb: null });
    expect(permission.phone()).toBeNull();
    plugin.state('n1', { adb: 'missing', reachable: false });
    expect(permission.phone()).toBeNull();
  });

  it('asks by the phone, not by the server, and shows the notice until the TV accepts', async () => {
    const asked = permission.askNow();
    await settle();
    expect(permission.phase()).toBe('asking');
    expect(plugin.allowAdb).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    expect(permission.heldByPhone('missing')).toBe(true);
    expect(permission.heldByPhone('pending')).toBe(true);
    expect(permission.waiting()).toBe(true);
    answer.ok();
    await asked;
    expect(permission.done()).toBe(true);
    expect(permission.waiting()).toBe(false);
    expect(permission.sheetOpen()).toBe(false);
    expect(permission.needs()).toBe(false);
    expect(permission.heldByPhone('granted')).toBe(false);
    expect(api.refreshShortcuts).not.toHaveBeenCalled();
    expect(leases.hold).not.toHaveBeenCalled();
    expect(plugin.cancelAdb).not.toHaveBeenCalled();
  });

  it.each([
    ['adb_unauthorized', 'expired'],
    ['cancelled', 'expired'],
    ['hidden', 'expired'],
    ['adb_unreachable', 'noprompt'],
    ['unreachable', 'unreachable'],
    ['unsupported', 'failed'],
    ['something new', 'failed'],
  ])('explains a request that ended with "%s" as "%s"', async (code, phase) => {
    const asked = permission.askNow();
    await settle();
    permission.heldByPhone('pending');
    answer.fail(code);
    await asked;
    expect(permission.waiting()).toBe(false);
    expect(permission.sheetOpen()).toBe(true);
    expect(permission.phase()).toBe(phase);
    expect(plugin.allowAdb).toHaveBeenCalledTimes(1);
  });

  it('a TV that never answers the phone ends the request, and the next tap asks again', async () => {
    vi.useFakeTimers();
    try {
      void permission.askNow();
      await vi.advanceTimersByTimeAsync(46_000);
      expect(permission.phase()).toBe('unreachable');
      expect(permission.sheetOpen()).toBe(true);
      expect(plugin.cancelAdb).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
      expect(permission.heldByPhone('missing')).toBe(false);
      void permission.ask();
      await vi.advanceTimersByTimeAsync(0);
      expect(plugin.allowAdb).toHaveBeenCalledTimes(2);
      permission.reset();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the request up when the person leaves, and says nothing after it', async () => {
    const asked = permission.askNow();
    await settle();
    permission.heldByPhone('pending');
    permission.detach();
    expect(plugin.cancelAdb).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    answer.fail('cancelled');
    await asked;
    expect(permission.sheetOpen()).toBe(false);
    expect(permission.waiting()).toBe(false);
    permission.attach();
  });

  it('gives the request up when the person picks another TV', async () => {
    const asked = permission.askNow();
    await settle();
    TestBed.inject(TvSelection).select('outra');
    TestBed.tick();
    expect(plugin.cancelAdb).toHaveBeenCalledTimes(1);
    answer.ok();
    await asked;
    expect(permission.done()).toBe(false);
  });

  it('goes to the PC once the TV accepted this phone', async () => {
    plugin.state('n1', { adb: 'granted' });
    leases.hold.mockResolvedValue({ lost: () => false, release: vi.fn() });
    await permission.askNow();
    expect(plugin.allowAdb).not.toHaveBeenCalled();
    expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
  });

  it('has nothing to ask in an app without the method', () => {
    TestBed.inject(PhoneTvs).plugin.update((app) => ({ ...app!, allowAdb: undefined }));
    expect(permission.phone()).toBeNull();
  });

  it('turns a refused "Atualizar lista" into the request of the phone', async () => {
    expect(permission.prompted()).toBe(true);
    await settle();
    expect(permission.sheetOpen()).toBe(true);
    expect(plugin.allowAdb).toHaveBeenCalledTimes(1);
    expect(api.state).not.toHaveBeenCalled();
  });

  it('offers the request without marking the shortcuts, and "Agora não" silences it', () => {
    permission.offer();
    expect(permission.sheetOpen()).toBe(true);
    expect(permission.phase()).toBe('intro');
    expect(permission.needs()).toBe(false);
    expect(plugin.allowAdb).not.toHaveBeenCalled();
    permission.dismiss();
    permission.offer();
    expect(permission.sheetOpen()).toBe(false);
  });
});
