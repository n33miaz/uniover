import { DestroyRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { type FakeTvStore, HOT, createFakeTvStore, makeTv } from '../tv-test-kit';
import {
  AUTO_CLEANUP_LOW_MEMORY_MB,
  AUTO_CLEANUP_QUIET_MS,
  TV_AUTO_CLEANUP_CLOCK,
  TvAutoCleanup,
  autoCleanupStorageKey,
} from './tv-auto-cleanup';
import { TvSelection } from './tv-selection';
import { TvStore } from './tv-store';
import {
  CLEANED,
  type FakeTvPlugin,
  createFakeTvPlugin,
  nativeError,
} from './transport/fake-tv-plugin';
import { PhoneTvs, phoneTvsStorageKey } from './transport/phone-tvs';

const DAY_MS = 24 * 60 * 60_000;
const SHORT = { ...CLEANED, memoryBeforeMb: 120, memoryAfterMb: 300, freedMb: 180 };

describe('TvAutoCleanup', () => {
  let now: number;
  let store: FakeTvStore;
  let plugin: FakeTvPlugin;
  let light: ReturnType<typeof vi.fn<(options: object) => Promise<object>>>;
  let auto: TvAutoCleanup;

  const signIn = (id: string) =>
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@example.com`,
      displayName: id,
      role: 'owner',
    });
  const settle = async () => {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
  };
  const pass = async (ms: number) => {
    now += ms;
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
  };
  const answered = async (status = {}) => {
    plugin.state('n1', { adb: 'granted', app: 'com.example.front', ...status });
    await settle();
  };

  /** The remote opens with `tvId` in use; `lightToo` is an app that has the light cleaning. */
  const open = async (tvId = 'phone:n1', { lightToo = true, agentOnline = false } = {}) => {
    localStorage.setItem(
      phoneTvsStorageKey('1'),
      JSON.stringify({ n1: tvId.startsWith('phone:') ? null : tvId }),
    );
    plugin.has('n1');
    plugin.install();
    if (lightToo) {
      const { Capacitor } = window as unknown as { Capacitor: { Plugins: { UniOverTv: object } } };
      Object.assign(Capacitor.Plugins.UniOverTv, { cleanupLight: light });
    }
    signIn('1');
    await TestBed.inject(PhoneTvs).start();
    const tv = makeTv(tvId);
    store.tvs.set([tv]);
    TestBed.inject(TvSelection).setTvs([tv]);
    store.state.set({ ...HOT, agentOnline });
    auto = TestBed.inject(TvAutoCleanup);
    auto.start(TestBed.inject(DestroyRef));
    await settle();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    now = new Date(2026, 9, 27, 16, 5).getTime();
    store = createFakeTvStore();
    plugin = createFakeTvPlugin();
    light = vi.fn<(options: object) => Promise<object>>().mockResolvedValue(SHORT);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TV_AUTO_CLEANUP_CLOCK, useValue: () => now },
      ],
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    plugin.remove();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('uses the numbers of the agent', () => {
    expect(AUTO_CLEANUP_LOW_MEMORY_MB).toBe(160);
    expect(AUTO_CLEANUP_QUIET_MS).toBe(15 * 60_000);
  });

  it('cleans once the TV answers, sparing the app in front, and keeps what came back', async () => {
    await open();
    expect(light).not.toHaveBeenCalled();
    await answered();
    expect(light).toHaveBeenCalledExactlyOnceWith({
      id: 'n1',
      belowMb: 160,
      front: 'com.example.front',
    });
    expect(auto.last()).toEqual({ at: now, freedMb: 180 });
    expect(plugin.cleanup).not.toHaveBeenCalled();
    expect(plugin.wake).not.toHaveBeenCalled();
  });

  it('runs once a day for each TV, also after the page opens again', async () => {
    await open();
    await answered();
    await pass(AUTO_CLEANUP_QUIET_MS);
    expect(light).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(autoCleanupStorageKey('1'))).toContain('2026-10-27');
    await pass(DAY_MS);
    expect(light).toHaveBeenCalledTimes(2);
  });

  it('a TV with memory to spare counts as seen today, and nothing is told', async () => {
    light.mockResolvedValue({ ...CLEANED, memoryAfterMb: null, freedMb: null });
    await open();
    await answered();
    await pass(AUTO_CLEANUP_QUIET_MS);
    expect(light).toHaveBeenCalledTimes(1);
    expect(auto.last()).toBeNull();
  });

  it('a cleaning that failed waits for the next day, in silence', async () => {
    light.mockRejectedValue(nativeError('adb_unreachable'));
    await open();
    await answered();
    await pass(AUTO_CLEANUP_QUIET_MS);
    expect(light).toHaveBeenCalledTimes(1);
    expect(auto.last()).toBeNull();
  });

  it.each(['pointerdown', 'keydown'])('waits for the quiet time after a %s', async (type) => {
    await open();
    document.dispatchEvent(new Event(type));
    await answered();
    await pass(AUTO_CLEANUP_QUIET_MS - 1);
    expect(light).not.toHaveBeenCalled();
    await pass(1);
    expect(light).toHaveBeenCalledTimes(1);
  });

  it('remembers the last use when the page opens again', async () => {
    localStorage.setItem(
      autoCleanupStorageKey('1'),
      JSON.stringify({ tvs: { n1: { usedAt: now - AUTO_CLEANUP_QUIET_MS + 1000 } } }),
    );
    await open();
    await answered();
    expect(light).not.toHaveBeenCalled();
    await pass(1000);
    expect(light).toHaveBeenCalledTimes(1);
  });

  it('a change made on the TV by another remote is use too', async () => {
    await open();
    await answered({ app: null });
    await answered({ app: null, volume: 23 });
    await answered({ volume: 23 });
    expect(light).not.toHaveBeenCalled();
    await pass(AUTO_CLEANUP_QUIET_MS);
    expect(light).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['does not answer', { reachable: false }],
    ['is off', { power: 'off' }],
    ['does not say its app', { app: null }],
    ['did not accept this phone by its debugging port', { adb: 'missing' }],
  ])('does nothing with a TV that %s', async (_, status) => {
    await open();
    await answered(status);
    expect(light).not.toHaveBeenCalled();
  });

  it('leaves a TV with its PC on to the PC', async () => {
    await open('casa', { agentOnline: true });
    await answered();
    expect(light).not.toHaveBeenCalled();
    expect(auto.available()).toBe(false);
  });

  it('waits to know whether the PC is on', async () => {
    await open('casa');
    store.state.set(null);
    await answered();
    expect(light).not.toHaveBeenCalled();
    store.state.set({ ...HOT, agentOnline: false });
    await settle();
    expect(light).toHaveBeenCalledTimes(1);
  });

  it('does nothing by itself in an app without the light cleaning', async () => {
    await open('phone:n1', { lightToo: false });
    await answered();
    expect(auto.available()).toBe(false);
    expect(plugin.cleanup).not.toHaveBeenCalled();
  });

  it('is on until the person turns it off, on this phone and for this account', async () => {
    await open();
    expect(auto.enabled()).toBe(true);
    auto.setEnabled(false);
    await answered();
    expect(light).not.toHaveBeenCalled();
    signIn('2');
    expect(auto.enabled()).toBe(true);
    signIn('1');
    expect(auto.enabled()).toBe(false);
    auto.setEnabled(true);
    await settle();
    expect(light).toHaveBeenCalledTimes(1);
  });

  it('stops with the page that started it', async () => {
    await open();
    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(DAY_MS);
    expect(vi.getTimerCount()).toBe(0);
    expect(light).not.toHaveBeenCalled();
  });
});
