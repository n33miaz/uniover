import { TestBed } from '@angular/core/testing';
import { TvRetry } from './tv-retry';
import { powerSilentText } from './tv-power';
import { tvLooksOff } from './tv-power-expect';
import { TvStore } from './tv-store';
import {
  api,
  createTvStore,
  disposeTvStore,
  emit,
  flush,
  hot,
  identify,
  problem,
  serverState,
  setVisibility,
} from './tv-store-harness';
import { parseState } from './tv-types';

describe('TvStore after a power tap', () => {
  const off = { ...hot, power: 'off', link: { version: 1, state: 'tv_off' } };
  const silent = { kind: 'error', text: powerSilentText() };
  let store: TvStore;

  const started = async (state: object) => {
    api.state.mockResolvedValue(parseState(state));
    store.start();
    await flush();
    api.state.mockClear();
  };
  const never = () => new Promise<never>(() => undefined);

  beforeEach(() => (store = createTvStore()));
  afterEach(() => disposeTvStore(store));

  it('shows the TV turning on at the tap, before any answer and without calling it on', async () => {
    await started(off);
    api.powerOn.mockReturnValue(never());
    // The reading does not hold the request back either.
    api.state.mockReturnValue(never());
    TestBed.inject(TvRetry).press();
    expect(store.expectedPower()).toBe('on');
    expect(store.status()).toBe('tv-off');
    await flush();
    expect(api.powerOn).toHaveBeenCalledTimes(1);
  });

  it('shows the TV turning off at the tap, and a second tap sends nothing', async () => {
    await started(hot);
    api.powerOff.mockReturnValue(never());
    void store.powerOff();
    expect(store.expectedPower()).toBe('off');
    expect(store.state()?.power).toBe('on');
    await store.powerOff();
    expect(api.powerOff).toHaveBeenCalledTimes(1);
  });

  it('a TV in Sleep Mode, which says "off", is turning off until its state changes', async () => {
    const sleeping = { ...hot, power: 'off', link: { version: 1, state: 'tv_sleep' } };
    await started(sleeping);
    api.powerOff.mockReturnValue(never());
    void store.powerOff();
    expect(store.expectedPower()).toBe('off');
    emit('tv.state', sleeping);
    expect(store.expectedPower()).toBe('off');
    emit('tv.state', { ...sleeping, link: { version: 1, state: 'tv_standby' } });
    expect(store.expectedPower()).toBeNull();
  });

  it('a tap to turn on never moves the border of the ring', async () => {
    await started(off);
    api.powerOn.mockReturnValue(never());
    const retry = TestBed.inject(TvRetry);
    retry.press();
    expect(retry.spinning()).toBe(false);
  });

  it('a new tap to turn on does not wait for the reading of the one that failed', async () => {
    await started(off);
    api.state.mockReturnValue(never());
    api.powerOn.mockRejectedValueOnce(problem(504, 'agent-timeout'));
    const retry = TestBed.inject(TvRetry);
    retry.press();
    await flush();
    expect(store.expectedPower()).toBeNull();
    api.powerOn.mockReturnValue(never());
    retry.press();
    expect(store.expectedPower()).toBe('on');
    await flush();
    expect(api.powerOn).toHaveBeenCalledTimes(2);
  });

  it('a second tap to turn on sends nothing while the TV starts', async () => {
    await started(off);
    api.powerOn.mockResolvedValue('waking');
    TestBed.inject(TvRetry).press();
    await vi.advanceTimersByTimeAsync(5_000);
    TestBed.inject(TvRetry).press();
    await store.wake();
    expect(api.powerOn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['on', off, hot, () => store.wake()],
    ['off', hot, off, () => store.powerOff()],
  ])('the state that shows the TV %s ends the wait at once', async (_, before, after, tap) => {
    await started(before);
    api.powerOn.mockReturnValue(never());
    api.powerOff.mockReturnValue(never());
    void tap();
    emit('tv.state', before);
    expect(store.expectedPower()).not.toBeNull();
    emit('tv.state', after);
    expect(store.expectedPower()).toBeNull();
    TestBed.tick();
    emit('tv.state', before);
    expect(store.expectedPower()).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.notice()).not.toEqual(silent);
  });

  it.each([
    ['on', off, 30_000, () => store.wake(), 'tv-off'],
    ['off', hot, 8_000, () => store.powerOff(), 'hot'],
  ])('a TV that does not turn %s is told once', async (_, before, wait, tap, status) => {
    await started(before);
    api.powerOn.mockResolvedValue('waking');
    void tap();
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(store.expectedPower()).not.toBeNull();
    expect(store.notice()).not.toEqual(silent);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.expectedPower()).toBeNull();
    expect(store.status()).toBe(status);
    expect(store.notice()).toEqual(silent);
    store.clearNotice();
    await vi.advanceTimersByTimeAsync(wait);
    expect(store.notice()).toBeNull();
  });

  it.each(['uncertain', null])('the answer %j ends the wait to turn on', async (outcome) => {
    await started(off);
    api.powerOn.mockResolvedValue(outcome);
    await store.wake();
    expect(store.expectedPower()).toBeNull();
  });

  it('a failure ends the wait at once, both ways', async () => {
    await started(off);
    api.powerOn.mockRejectedValue(problem(504, 'agent-timeout'));
    await store.wake();
    expect(store.expectedPower()).toBeNull();
    emit('tv.state', hot);
    api.powerOff.mockRejectedValue(problem(504, 'agent-timeout'));
    await store.powerOff();
    expect(store.expectedPower()).toBeNull();
  });

  it('a late answer to "turn off" does not end the wait of a later "turn on"', async () => {
    await started(hot);
    let refuse!: (error: unknown) => void;
    api.powerOff.mockReturnValue(new Promise((_, fail) => (refuse = fail)));
    const late = store.powerOff();
    emit('tv.state', off);
    TestBed.tick();
    api.powerOn.mockReturnValue(never());
    void store.wake();
    refuse(problem(504, 'agent-timeout'));
    await late;
    expect(store.expectedPower()).toBe('on');
  });

  it('a TV the agent confirmed off is never called silent', async () => {
    await started(hot);
    api.powerOff.mockResolvedValue('off');
    await store.powerOff();
    expect(api.state).toHaveBeenCalledTimes(1);
    expect(store.expectedPower()).toBe('off');
    store.clearNotice();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(store.expectedPower()).toBeNull();
    expect(store.notice()).toBeNull();
  });

  it('reads the state every 2 s during the wait, only with the page visible', async () => {
    await started(off);
    api.powerOn.mockReturnValue(never());
    void store.wake();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(api.state).toHaveBeenCalledTimes(2);
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(api.state).toHaveBeenCalledTimes(2);
    setVisibility('visible');
    api.state.mockClear();
    api.state.mockResolvedValue(parseState(hot));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.status()).toBe('hot');
    TestBed.tick();
    api.state.mockClear();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.state).not.toHaveBeenCalled();
  });

  it('another account drops the wait, and so does another TV', async () => {
    const tv = { isDefault: false, agentSlug: null, kind: 'android', online: true };
    api.tvs.mockResolvedValue([
      { ...tv, id: 'a', name: 'A', isDefault: true, capabilities: [] },
      { ...tv, id: 'b', name: 'B', capabilities: [] },
    ]);
    await started(hot);
    api.powerOff.mockReturnValue(never());
    void store.powerOff();
    store.selectTv('b');
    expect(store.expectedPower()).toBeNull();
    await flush();
    void store.powerOff();
    expect(store.expectedPower()).toBe('off');
    identify('2');
    expect(store.expectedPower()).toBeNull();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.notice()).toBeNull();
  });

  it('a PC that goes off, or no network, ends the wait without blaming the TV', async () => {
    await started(off);
    api.powerOn.mockReturnValue(never());
    void store.wake();
    serverState.set('offline');
    expect(store.expectedPower()).toBeNull();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(store.notice()).toBeNull();
  });
});

describe('tvLooksOff', () => {
  it.each([
    ['tv-off', 'tv_off', 'off', true],
    ['hot', 'tv_standby', 'off', true],
    ['hot', 'tv_sleep', 'off', false],
    ['hot', 'ready', 'on', false],
    ['pc-off', 'pc_offline', 'off', false],
    ['tv-unreachable', null, 'unknown', false],
  ] as const)('%s with the link %s and the power %s: %s', (status, link, power, expected) => {
    expect(tvLooksOff(status, link, power)).toBe(expected);
  });
});
