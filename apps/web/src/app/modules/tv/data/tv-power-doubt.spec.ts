import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import type { StreamEvent } from '../../../core/sse/stream.service';
import { StreamService } from '../../../core/sse/stream.service';
import { makeTv } from '../tv-test-kit';
import {
  type FakeTvPlugin,
  REACHABLE,
  createFakeTvPlugin,
  nativeError,
} from './transport/fake-tv-plugin';
import { phoneTvsStorageKey } from './transport/phone-tvs';
import { TvApi } from './tv-api';
import { TvStore } from './tv-store';
import {
  api,
  createTvStore,
  disposeTvStore,
  emit,
  flush,
  hot,
  identify,
  online,
  problem,
  serverState,
} from './tv-store-harness';
import { parseState } from './tv-types';

const OFF = { ...hot, power: 'off', link: { version: 1, state: 'tv_off' } };
const HIDDEN = { ...hot, power: 'unknown' };

describe('a turn-on the phone carried and the TV did not confirm', () => {
  const off = { ...REACHABLE, power: 'off' as const };
  const hidden = { ...REACHABLE, power: 'unknown' as const };
  let plugin: FakeTvPlugin;
  let store: TvStore;

  const settle = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
    TestBed.tick();
  };
  /** The phone carries the first of two TVs of the account, with the PC off. */
  const start = async (status: typeof REACHABLE) => {
    plugin.wake.mockResolvedValue(status);
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: 'sala', n2: 'quarto' }));
    store = TestBed.inject(TvStore);
    store.start();
    await settle();
  };
  const turnOn = async (answer: object) => {
    plugin.wake.mockResolvedValue(answer as typeof REACHABLE);
    await store.wake();
    await settle();
  };
  const turnOnRequests = () =>
    plugin.wake.mock.calls.filter(([options]) => (options as { power: boolean }).power).length;

  beforeEach(() => {
    localStorage.clear();
    online.set(true);
    serverState.set('ok');
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.has('n2', 'Quarto');
    plugin.install();
    for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue(undefined);
    api.tvs.mockResolvedValue([makeTv('sala', { isDefault: true }), makeTv('quarto')]);
    api.state.mockResolvedValue(
      parseState({ ...hot, power: 'unknown', connection: 'disconnected', agentOnline: false }),
    );
    api.shortcuts.mockResolvedValue([]);
    api.latestCleanup.mockResolvedValue(null);
    api.powerSchedule.mockResolvedValue({ active: null, last: null });
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: StreamService, useValue: { open: () => new Subject<StreamEvent>() } },
        { provide: ConnectivityService, useValue: { online, serverState, quiet: () => false } },
      ],
    });
    identify('1');
  });

  afterEach(() => {
    store.stop();
    plugin.remove();
    localStorage.clear();
  });

  it('a phone turn-on ending in unknown does not show the TV as on', async () => {
    await start(off);
    expect(store.unconfirmed()).toBe(false);
    await turnOn({ ...hidden, turnOn: 'unknown' });
    expect(store.unconfirmed()).toBe(true);
    expect(store.turnsOn()).toBe(true);
    expect(store.canSend()).toBe(true);
  });

  it('an app that tells no result, reachable with unknown power, does not show the TV as on', async () => {
    await start(off);
    await turnOn(hidden);
    expect(store.unconfirmed()).toBe(true);
    expect(store.turnsOn()).toBe(true);
  });

  it('a TV that reports on ends the mark', async () => {
    await start(off);
    await turnOn({ ...hidden, turnOn: 'unknown' });
    expect(store.unconfirmed()).toBe(true);
    plugin.state('n1', { power: 'on' });
    TestBed.tick();
    expect(store.unconfirmed()).toBe(false);
    plugin.state('n1', { power: 'unknown' });
    TestBed.tick();
    expect(store.unconfirmed()).toBe(false);
    expect(store.turnsOn()).toBe(false);
  });

  it('a remote key accepted ends the mark', async () => {
    await start(off);
    await turnOn({ ...hidden, turnOn: 'unknown' });
    api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
    expect(await store.sendKey('OK')).toBe(false);
    expect(store.unconfirmed()).toBe(true);
    expect(await store.sendKey('OK')).toBe(true);
    expect(store.unconfirmed()).toBe(false);
  });

  it('a key from before the request does not end its mark', async () => {
    await start(off);
    let accept!: () => void;
    api.sendKey.mockReturnValueOnce(new Promise<void>((done) => (accept = done)));
    const early = store.sendKey('OK');
    await turnOn({ ...hidden, turnOn: 'unknown' });
    accept();
    await early;
    expect(store.unconfirmed()).toBe(true);
  });

  it('a TV that never reports power and was not asked to turn on is unchanged', async () => {
    await start(hidden);
    expect(store.status()).toBe('hot');
    expect(store.unconfirmed()).toBe(false);
    expect(store.turnsOn()).toBe(false);
    // "Try again" on a TV in normal use is not a request to turn it on.
    await turnOn(hidden);
    expect(store.unconfirmed()).toBe(false);
  });

  it('changing TV drops the mark', async () => {
    await start(off);
    await turnOn({ ...hidden, turnOn: 'unknown' });
    expect(store.unconfirmed()).toBe(true);
    store.selectTv('quarto');
    await settle();
    expect(store.status()).toBe('hot');
    expect(store.unconfirmed()).toBe(false);
    store.selectTv('sala');
    await settle();
    expect(store.unconfirmed()).toBe(false);
  });

  it('another tap asks the app again, which reads the power itself, and makes a new mark', async () => {
    await start(off);
    await turnOn({ ...hidden, turnOn: 'unknown' });
    expect(turnOnRequests()).toBe(1);
    await turnOn({ ...hidden, turnOn: 'unknown' });
    expect(turnOnRequests()).toBe(2);
    expect(store.unconfirmed()).toBe(true);
    await turnOn({ ...REACHABLE, turnOn: 'on' });
    expect(store.unconfirmed()).toBe(false);
  });

  it('a TV that answers only after the app gave up is not shown as on', async () => {
    await start(off);
    plugin.wake.mockRejectedValue(nativeError('uncertain'));
    await store.wake();
    plugin.state('n1', { power: 'unknown' });
    TestBed.tick();
    expect(store.status()).toBe('hot');
    expect(store.unconfirmed()).toBe(true);
  });
});

describe('a turn-on the PC carried and the TV did not confirm', () => {
  let store: TvStore;

  const started = async (state: object) => {
    api.state.mockResolvedValue(parseState(state));
    store.start();
    await flush();
  };

  beforeEach(() => (store = createTvStore()));
  afterEach(() => disposeTvStore(store));

  it.each(['uncertain', 'waking', null])(
    'the answer %j does not show it as on',
    async (outcome) => {
      await started(OFF);
      api.powerOn.mockResolvedValue(outcome);
      await store.wake();
      expect(store.unconfirmed()).toBe(false);
      emit('tv.state', HIDDEN);
      expect(store.status()).toBe('hot');
      expect(store.unconfirmed()).toBe(true);
      expect(store.turnsOn()).toBe(true);
    },
  );

  it.each(['on', 'already_on'])('the answer "%s" is a confirmation', async (outcome) => {
    await started(OFF);
    api.powerOn.mockResolvedValue(outcome);
    await store.wake();
    emit('tv.state', HIDDEN);
    expect(store.unconfirmed()).toBe(false);
  });

  it('a failure is no confirmation either', async () => {
    await started(OFF);
    api.powerOn.mockRejectedValue(problem(504, 'agent-timeout'));
    await store.wake();
    emit('tv.state', HIDDEN);
    expect(store.unconfirmed()).toBe(true);
  });

  it('another tap shows the TV turning on until the answer, and sends one request', async () => {
    await started(OFF);
    api.powerOn.mockResolvedValue('uncertain');
    await store.wake();
    emit('tv.state', HIDDEN);
    let answer!: (outcome: string) => void;
    api.powerOn.mockClear();
    api.powerOn.mockReturnValue(new Promise((done) => (answer = done)));
    const again = store.wake();
    void store.wake();
    emit('tv.state', HIDDEN);
    TestBed.tick();
    expect(store.expectedPower()).toBe('on');
    answer('uncertain');
    await again;
    expect(api.powerOn).toHaveBeenCalledTimes(1);
    expect(store.expectedPower()).toBeNull();
    expect(store.unconfirmed()).toBe(true);
  });

  it.each(['tv_standby', 'tv_sleep'])(
    'a TV that says it is in %s is not in doubt',
    async (link) => {
      await started(OFF);
      api.powerOn.mockResolvedValue('uncertain');
      await store.wake();
      emit('tv.state', { ...OFF, link: { version: 1, state: link } });
      expect(store.status()).toBe('hot');
      expect(store.unconfirmed()).toBe(false);
    },
  );

  it('a request to turn the TV off drops the mark', async () => {
    await started(OFF);
    api.powerOn.mockResolvedValue('uncertain');
    await store.wake();
    emit('tv.state', HIDDEN);
    expect(store.unconfirmed()).toBe(true);
    await store.powerOff();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(store.unconfirmed()).toBe(false);
  });

  it('another account drops the mark', async () => {
    await started(OFF);
    api.powerOn.mockResolvedValue('uncertain');
    await store.wake();
    emit('tv.state', HIDDEN);
    expect(store.unconfirmed()).toBe(true);
    identify('2');
    expect(store.unconfirmed()).toBe(false);
  });
});
