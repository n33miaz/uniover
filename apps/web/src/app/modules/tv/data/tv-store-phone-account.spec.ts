import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { makeShortcut, makeTv } from '../tv-test-kit';
import { type FakeTvPlugin, createFakeTvPlugin, nativeError } from './transport/fake-tv-plugin';
import { PhoneTvAccount } from './transport/phone-tv-account';
import { PhoneTvs, phoneTvsStorageKey } from './transport/phone-tvs';
import { TV_SAME_QUESTION } from './transport/tv-link-question';
import { type AddRegistration, TvAddApi } from './tv-add-api';
import { TvApi, phoneState } from './tv-api';
import { TvSelection, tvSelectedStorageKey } from './tv-selection';
import { TvStore } from './tv-store';
import { ENTRY_RETRY_MAX_MS, ENTRY_RETRY_MS } from './tv-store-phone';
import type { TvSummary } from './tv-types';

const CASA = makeTv('casa', { isDefault: true });
/** As the server lists a TV without a PC. */
const SALA: TvSummary = makeTv('sala', {
  name: 'Sala',
  agentSlug: null,
  online: false,
  capabilities: [],
  appOnly: true,
});

describe('TvStore with the TVs of the phone in the account', () => {
  const online = signal(true);
  const serverState = signal<ServerState>('ok');
  const api = {
    tvs: vi.fn(),
    state: vi.fn(),
    shortcuts: vi.fn(),
    wake: vi.fn(),
    presence: vi.fn(),
    sendKey: vi.fn(),
    latestCleanup: vi.fn(),
    powerSchedule: vi.fn(),
    layout: vi.fn(),
  };
  const register = vi.fn<(tv: object) => Promise<AddRegistration>>();
  const ask = vi.fn();
  let plugin: FakeTvPlugin;
  let store: TvStore;
  let open: ReturnType<typeof vi.fn>;

  const settle = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
    TestBed.tick();
  };

  const start = async (inUse: string, links: Record<string, string | null> = {}) => {
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify(links));
    // What choosing that TV in the list leaves on the device.
    const chosen = { id: inUse, isDefault: false, ...(inUse === 'sala' && { appOnly: true }) };
    localStorage.setItem(tvSelectedStorageKey('1'), JSON.stringify(chosen));
    store = TestBed.inject(TvStore);
    store.start();
    await settle();
  };

  beforeEach(() => {
    localStorage.clear();
    online.set(true);
    serverState.set('ok');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.tellsAccount();
    plugin.install();
    open = vi.fn(() => new Subject<StreamEvent>().asObservable());
    for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue(undefined);
    register.mockReset().mockResolvedValue({ outcome: 'added', tv: SALA });
    ask.mockReset().mockResolvedValue(null);
    api.tvs.mockResolvedValue([CASA]);
    api.shortcuts.mockResolvedValue([makeShortcut(1)]);
    api.latestCleanup.mockResolvedValue(null);
    api.powerSchedule.mockResolvedValue({ active: null, last: null });
    api.state.mockImplementation(async () =>
      phoneState(TestBed.inject(PhoneTvs).find('phone:n1'), null),
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: TvAddApi, useValue: { register } },
        { provide: TV_SAME_QUESTION, useValue: ask },
        { provide: StreamService, useValue: { open } },
        { provide: ConnectivityService, useValue: { online, serverState, quiet: () => false } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
  });

  afterEach(() => {
    store.stop();
    plugin.remove();
    localStorage.clear();
  });

  it('the open remote does not blink when its TV enters the account', async () => {
    let answer!: (result: AddRegistration) => void;
    register.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await start('phone:n1', { n1: null });
    expect(store.selectedTv()?.id).toBe('phone:n1');
    const shown = store.shortcuts();
    const reads = api.shortcuts.mock.calls.length;
    expect(shown).toHaveLength(1);
    answer({ outcome: 'added', tv: SALA });
    for (let turn = 0; turn < 40; turn++) {
      await Promise.resolve();
      TestBed.tick();
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
      expect(store.shortcuts()).toBe(shown);
    }
    expect(store.selectedTv()).toMatchObject({ id: 'sala', online: true, link: 'ready' });
    expect(store.selectedTv()?.capabilities).toContain('tv.text.v1');
    expect(store.tvs()?.map((tv) => tv.id)).toEqual(['casa', 'sala']);
    expect(api.shortcuts).toHaveBeenCalledTimes(reads);
    // No stream, no wake and no presence: the server has nothing to do for it.
    expect(open).not.toHaveBeenCalled();
    expect(api.wake).not.toHaveBeenCalled();
    expect(await store.sendKey('OK')).toBe(true);
  });

  it('a list asked for before the TV entered the account does not take it away', async () => {
    let answer!: (list: TvSummary[]) => void;
    register.mockResolvedValue({ outcome: 'later' });
    await start('phone:n1', { n1: null });
    const phones = TestBed.inject(PhoneTvs);
    api.tvs.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const reading = store.refreshTvs();
    await settle();
    register.mockResolvedValue({ outcome: 'added', tv: SALA });
    await TestBed.inject(PhoneTvAccount).register();
    expect(phones.linkedTo('n1')).toBe('sala');
    answer([CASA]);
    await reading;
    await settle();
    expect(phones.linkedTo('n1')).toBe('sala');
    expect(plugin.forget).not.toHaveBeenCalled();
    expect(store.selectedTv()?.id).toBe('sala');
    expect(store.status()).toBe('hot');
  });

  it('without internet the TV stays only of the phone, and enters the account when it is back', async () => {
    serverState.set('offline');
    api.tvs.mockRejectedValue(new Error('offline'));
    await start('phone:n1', { n1: null });
    expect(store.status()).toBe('hot');
    expect(register).not.toHaveBeenCalled();
    serverState.set('ok');
    api.tvs.mockResolvedValue([CASA]);
    window.dispatchEvent(new Event('online'));
    await settle();
    expect(register).toHaveBeenCalledTimes(1);
    expect(store.selectedTv()?.id).toBe('sala');
    expect(store.status()).toBe('hot');
  });

  describe('tries again by itself', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('when the account could not take the TV, which goes on working', async () => {
      register.mockResolvedValue({ outcome: 'later' });
      await start('phone:n1', { n1: null });
      expect(register).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(ENTRY_RETRY_MS);
      await settle();
      expect(register).toHaveBeenCalledTimes(2);
      expect(store.status()).toBe('hot');
      expect(await store.sendKey('OK')).toBe(true);
      // Each wait is longer than the one before.
      await vi.advanceTimersByTimeAsync(ENTRY_RETRY_MS);
      await settle();
      expect(register).toHaveBeenCalledTimes(2);
      register.mockResolvedValue({ outcome: 'added', tv: SALA });
      await vi.advanceTimersByTimeAsync(ENTRY_RETRY_MS);
      await settle();
      expect(register).toHaveBeenCalledTimes(3);
      expect(store.selectedTv()?.id).toBe('sala');
      await vi.advanceTimersByTimeAsync(ENTRY_RETRY_MAX_MS * 2);
      expect(register).toHaveBeenCalledTimes(3);
    });

    it('when the list of the account did not come', async () => {
      api.tvs.mockRejectedValue(new Error('503'));
      await start('phone:n1', { n1: null });
      expect(store.status()).toBe('hot');
      expect(register).not.toHaveBeenCalled();
      api.tvs.mockResolvedValue([CASA]);
      await vi.advanceTimersByTimeAsync(ENTRY_RETRY_MS);
      await settle();
      expect(register).toHaveBeenCalledTimes(1);
      expect(store.selectedTv()?.id).toBe('sala');
    });

    it('but not after a refusal', async () => {
      register.mockResolvedValue({ outcome: 'refused' });
      await start('phone:n1', { n1: null });
      const lists = api.tvs.mock.calls.length;
      await vi.advanceTimersByTimeAsync(ENTRY_RETRY_MS * 2);
      await settle();
      expect(register).toHaveBeenCalledTimes(1);
      expect(api.tvs).toHaveBeenCalledTimes(lists);
    });
  });

  it('a TV just paired shows up in the open list by itself and enters the account', async () => {
    plugin.remove();
    plugin = createFakeTvPlugin();
    plugin.tellsAccount();
    plugin.install();
    await start('casa');
    expect(store.tvs()?.map((tv) => tv.id)).toEqual(['casa']);
    plugin.has('n1');
    await TestBed.inject(PhoneTvs).keep({ id: 'n1', family: 'android' }, null);
    await settle();
    expect(store.tvs()?.map((tv) => tv.id)).toEqual(['casa', 'phone:n1']);
    await store.refreshTvs();
    await settle();
    expect(store.tvs()?.map((tv) => tv.id)).toEqual(['casa', 'sala']);
  });

  it('opens on a TV just received, even with a list from before on the screen', async () => {
    await start('casa', { n1: 'casa' });
    store.stop();
    TestBed.inject(TvSelection).prefer('sala');
    let answer!: (list: TvSummary[]) => void;
    api.tvs.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    store.start();
    await settle();
    plugin.state('n1', { volume: 30, reachable: false });
    await settle();
    answer([CASA, SALA]);
    await settle();
    expect(store.selectedTv()?.id).toBe('sala');
    expect(store.status()).toBe('app-unpaired');
  });

  it('opens without internet on the TV that entered the account', async () => {
    api.tvs.mockResolvedValue([CASA, SALA]);
    await start('phone:n1', { n1: null });
    store.stop();
    serverState.set('offline');
    store.start();
    await settle();
    expect(store.selectedTv()?.id).toBe('sala');
    expect(store.canSend()).toBe(true);
  });

  it('a TV taken out of the account is forgotten by the phone', async () => {
    api.tvs.mockResolvedValue([CASA, SALA]);
    await start('sala', { n1: 'sala' });
    expect(store.status()).toBe('hot');
    api.tvs.mockResolvedValue([CASA]);
    await store.refreshTvs();
    await settle();
    expect(plugin.forget).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    expect(store.selectedTv()?.id).toBe('casa');
    expect(register).not.toHaveBeenCalled();
  });

  it('an older app keeps the TV as it always did', async () => {
    plugin.remove();
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.install();
    await start('phone:n1', { n1: null });
    expect(register).not.toHaveBeenCalled();
    expect(store.selectedTv()?.id).toBe('phone:n1');
    expect(store.status()).toBe('hot');
  });

  describe('a TV without a PC that this phone did not pair', () => {
    beforeEach(() => {
      api.tvs.mockResolvedValue([CASA, SALA]);
      api.state.mockResolvedValue({ ...phoneState(null, null) });
    });

    it('may be paired here, and sends nothing until then', async () => {
      await start('sala');
      expect(store.status()).toBe('app-unpaired');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toContain('ainda não foi pareado');
      expect(await store.sendKey('OK')).toBe(false);
      expect(open).not.toHaveBeenCalled();
      expect(api.wake).not.toHaveBeenCalled();
      await TestBed.inject(PhoneTvs).keep({ id: 'n1', family: 'android' }, 'sala');
      plugin.state('n1');
      await settle();
      expect(store.status()).toBe('hot');
      expect(store.selectedTv()).toMatchObject({ id: 'sala', online: true });
      expect(register).not.toHaveBeenCalled();
    });

    it.each([
      ['a browser', () => plugin.remove()],
      ['an app that refuses the page', () => plugin.info.mockRejectedValue(nativeError('origin'))],
      [
        'an app without that kind of TV',
        () =>
          plugin.info.mockResolvedValue({ version: 1, families: [{ id: 'roku', features: [] }] }),
      ],
    ])('says it only works from the app: %s', async (_name, prepare) => {
      prepare();
      await start('sala');
      expect(store.status()).toBe('app-only');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toContain('só pelo app Android');
      expect(open).not.toHaveBeenCalled();
      expect(api.wake).not.toHaveBeenCalled();
    });

    it('is known before the list arrives, from the last visit', async () => {
      plugin.remove();
      localStorage.setItem(phoneTvsStorageKey('1'), '{}');
      localStorage.setItem(
        tvSelectedStorageKey('1'),
        JSON.stringify({ id: 'sala', isDefault: false, appOnly: true }),
      );
      api.tvs.mockReturnValue(new Promise(() => undefined));
      store = TestBed.inject(TvStore);
      store.start();
      await settle();
      expect(store.status()).toBe('app-only');
      expect(open).not.toHaveBeenCalled();
    });
  });
});
