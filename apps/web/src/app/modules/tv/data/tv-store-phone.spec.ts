import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { makeShortcut, makeTv } from '../tv-test-kit';
import {
  type FakeTvPlugin,
  REACHABLE,
  createFakeTvPlugin,
  nativeError,
} from './transport/fake-tv-plugin';
import { PhoneTvs, phoneTvsStorageKey } from './transport/phone-tvs';
import { TvApi, phoneState } from './tv-api';
import { TvSelection, tvListStorageKey, tvSelectedStorageKey } from './tv-selection';
import { TvStateCache } from './tv-state-cache';
import { TvStore } from './tv-store';
import type { TvState, TvSummary } from './tv-types';

const AGENT_OFF: TvState = {
  power: 'unknown',
  volume: null,
  app: null,
  connection: 'disconnected',
  agentOnline: false,
  offlineSince: '2026-12-20T10:00:00Z',
  updatedAt: null,
};
const AGENT_HOT: TvState = {
  ...AGENT_OFF,
  power: 'on',
  volume: 11,
  connection: 'hot',
  agentOnline: true,
  offlineSince: null,
};

describe('TvStore with a TV the phone carries', () => {
  const online = signal(true);
  const serverState = signal<ServerState>('ok');
  const api = {
    tvs: vi.fn(),
    state: vi.fn(),
    shortcuts: vi.fn(),
    wake: vi.fn(),
    powerOn: vi.fn(),
    presence: vi.fn(),
    sendKey: vi.fn(),
    launch: vi.fn(),
    cleanup: vi.fn(),
    latestCleanup: vi.fn(),
    powerSchedule: vi.fn(),
  };
  let plugin: FakeTvPlugin;
  let store: TvStore;
  let events: Subject<StreamEvent>;
  let open: ReturnType<typeof vi.fn>;

  const settle = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
    TestBed.tick();
  };

  /** `link`: the TV of the account the phone's TV is, or `null` for one only of the phone. */
  const start = async (link: string | null, state = AGENT_OFF) => {
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: link }));
    api.state.mockImplementation(async () =>
      TestBed.inject(TvSelection).tvId() === 'phone:n1'
        ? phoneState(TestBed.inject(PhoneTvs).find('phone:n1'), null)
        : state,
    );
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
    plugin.install();
    events = new Subject<StreamEvent>();
    open = vi.fn(() => events.asObservable());
    for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue(undefined);
    api.tvs.mockResolvedValue([makeTv('casa', { isDefault: true, online: false })]);
    api.shortcuts.mockResolvedValue([]);
    api.latestCleanup.mockResolvedValue(null);
    api.powerSchedule.mockResolvedValue({ active: null, last: null });
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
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

  it('turns the controls on with the PC off and the phone reaching the TV', async () => {
    await start('casa');
    expect(store.status()).toBe('hot');
    expect(store.canSend()).toBe(true);
    expect(store.disabledReason()).toBeNull();
    expect(store.pcOff()).toBe(false);
    expect(store.linkState()).toBe('ready');
    expect(store.state()).toMatchObject({ volume: 22, connection: 'hot', agentOnline: false });
    expect(await store.sendKey('OK')).toBe(true);
  });

  it('follows the TV by the phone, even when the PC tells something older', async () => {
    await start('casa', AGENT_HOT);
    plugin.state('n1', { volume: 35 });
    events.next({ type: 'tv.state', data: JSON.stringify(AGENT_HOT), lastEventId: '' });
    expect(store.state()?.volume).toBe(35);
    plugin.state('n1', { reachable: false });
    expect(store.state()?.volume).toBe(11);
    expect(store.status()).toBe('hot');
  });

  it('says that the TV is off, not the PC, when the phone loses the TV and the PC is off', async () => {
    await start('casa');
    plugin.state('n1', { reachable: false });
    expect(store.status()).toBe('tv-off');
    expect(store.canSend()).toBe(false);
    expect(store.tapRetries()).toBe(true);
    expect(store.byPhone()).toBe(true);
  });

  it('does not call the wake and the presence of the PC while the phone carries the TV', async () => {
    await start('casa', AGENT_HOT);
    expect(plugin.wake).toHaveBeenCalledWith({ id: 'n1', power: false });
    document.dispatchEvent(new Event('pointerdown'));
    await store.wake();
    await settle();
    expect(api.wake).not.toHaveBeenCalled();
    expect(api.powerOn).not.toHaveBeenCalled();
    expect(api.presence).not.toHaveBeenCalled();
    expect(plugin.wake).toHaveBeenLastCalledWith({ id: 'n1', power: true });
  });

  it('calls them when the phone does not reach the TV', async () => {
    plugin.wake.mockRejectedValue(nativeError('unreachable'));
    await start('casa', AGENT_HOT);
    expect(api.wake).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event('pointerdown'));
    await settle();
    expect(api.presence).toHaveBeenCalledTimes(1);
  });

  it('asks the PC to turn the TV on once when the phone does not reach it, for two touches', async () => {
    plugin.wake.mockRejectedValue(nativeError('unreachable'));
    await start('casa', AGENT_HOT);
    api.wake.mockClear();
    plugin.wake.mockClear();
    await Promise.all([store.wake(), store.wake()]);
    expect(plugin.wake).toHaveBeenCalledTimes(1);
    expect(api.powerOn).toHaveBeenCalledTimes(1);
    expect(api.wake).not.toHaveBeenCalled();
  });

  // Both the app and the agent may press POWER, a toggle: two at once could turn the TV off again.
  it('asks the PC to turn the TV on only after the phone gave up, and waits for it from then on', async () => {
    plugin.wake.mockRejectedValue(nativeError('unreachable'));
    await start('casa', { ...AGENT_HOT, power: 'off', link: 'tv_off' });
    let giveUp!: (error: unknown) => void;
    plugin.wake.mockReturnValue(new Promise((_, fail) => (giveUp = fail)));
    api.powerOn.mockReturnValue(new Promise(() => undefined));
    void store.wake();
    await settle();
    expect(store.expectedPower()).toBe('on');
    expect(api.powerOn).not.toHaveBeenCalled();
    giveUp(nativeError('unreachable'));
    await settle();
    expect(api.powerOn).toHaveBeenCalledTimes(1);
    expect(store.expectedPower()).toBe('on');
  });

  it('goes on waiting, with no gap, while the phone tries for longer than the wait', async () => {
    plugin.wake.mockRejectedValue(nativeError('unreachable'));
    await start('casa', { ...AGENT_HOT, power: 'off', link: 'tv_off' });
    plugin.wake.mockReturnValue(new Promise(() => undefined));
    api.powerOn.mockReturnValue(new Promise(() => undefined));
    vi.useFakeTimers();
    try {
      void store.wake();
      for (let second = 0; second < 45; second++) {
        await vi.advanceTimersByTimeAsync(1_000);
        expect(store.expectedPower(), `${second + 1} s`).toBe('on');
      }
    } finally {
      vi.useRealTimers();
    }
  });

  describe('turning the TV on', () => {
    const advice = () => TestBed.inject(FailureHelpService).view()?.help.message ?? null;
    const recorded = () => {
      const record = vi.spyOn(TestBed.inject(ClientTelemetry), 'record');
      return () => record.mock.calls.map(([event]) => event.code);
    };
    const OFF = { ...REACHABLE, power: 'off' as const };

    it('shows the TV turning on until it answers, and on only when it says so', async () => {
      plugin.wake.mockResolvedValue(OFF);
      await start('casa');
      expect(store.status()).toBe('tv-off');
      let answer!: (status: typeof REACHABLE) => void;
      plugin.wake.mockReturnValue(new Promise((done) => (answer = done)));
      const asked = store.wake();
      await settle();
      expect(store.status()).toBe('tv-waking');
      expect(store.disabledReason()).toBe('Ligando a TV. Aguarde a resposta dela.');
      expect(store.notice()).toBeNull();
      answer({ ...REACHABLE, turnOn: 'on' });
      await asked;
      expect(store.status()).toBe('hot');
      expect(store.notice()).toEqual({ kind: 'info', text: 'TV ligada' });
      expect(advice()).toBeNull();
    });

    it('says that a TV that answered is still off, and records it', async () => {
      await start('casa');
      const codes = recorded();
      plugin.wake.mockResolvedValue({ ...OFF, turnOn: 'still_off' });
      await store.wake();
      expect(store.status()).toBe('tv-off');
      expect(advice()).toBe('A TV respondeu, mas continua desligada. Ligue pelo controle.');
      expect(codes()).toEqual(['tv-on:android:confirm:still_off']);
      expect(api.powerOn).not.toHaveBeenCalled();
    });

    it('asks the person to look when the TV answers without telling its power', async () => {
      await start('casa');
      plugin.wake.mockResolvedValue({ ...REACHABLE, power: 'unknown', turnOn: 'unknown' });
      await store.wake();
      expect(advice()).toBe('A TV respondeu. Veja se a tela acendeu.');
      expect(store.notice()).toBeNull();
    });

    it('shows the setting once when the TV does not answer', async () => {
      await start('casa');
      const codes = recorded();
      plugin.wake.mockRejectedValue(nativeError('unreachable'));
      await store.wake();
      expect(advice()).toContain('confira este ajuste');
      await store.wake();
      expect(advice()).toBe('A TV não respondeu. Ligue pelo controle.');
      expect(codes()).toContain('tv-on:android:wake:unreachable');
    });

    it('says how the app learns to turn on a TV whose address it never saw', async () => {
      await start('casa');
      plugin.wake.mockRejectedValue(nativeError('no_address'));
      await store.wake();
      expect(advice()).toContain('Ligue a TV pelo controle uma vez, com o app aberto');
    });

    it('speaks of the TV, not of the PC, when the PC could not help either', async () => {
      plugin.wake.mockRejectedValue(nativeError('unreachable'));
      await start('casa', AGENT_HOT);
      api.powerOn.mockRejectedValue(new HttpErrorResponse({ status: 503 }));
      await store.wake();
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      expect(advice()).toContain('A TV não respondeu.');
    });

    it('speaks of the TV, not of the PC, when an old PC answers without a result', async () => {
      plugin.wake.mockRejectedValue(nativeError('unreachable'));
      await start('casa', AGENT_HOT);
      api.powerOn.mockResolvedValue(null);
      await store.wake();
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      expect(advice()).toContain('A TV não respondeu.');
      expect(store.notice()).toBeNull();
    });

    it('leaves the answer to the PC when it turned the TV on', async () => {
      plugin.wake.mockRejectedValue(nativeError('unreachable'));
      await start('casa', AGENT_HOT);
      api.powerOn.mockResolvedValue('on');
      await store.wake();
      expect(advice()).toBeNull();
    });

    it('says nothing new with an app that does not tell how it ended', async () => {
      await start('casa');
      const codes = recorded();
      plugin.wake.mockResolvedValue(OFF);
      await store.wake();
      expect(store.notice()).toBeNull();
      expect(advice()).toBeNull();
      expect(codes()).toEqual([]);
    });
  });

  describe('while the phone turns the TV on', () => {
    const uncertain = 'A TV não respondeu se está ligada.';
    const advice = () => TestBed.inject(FailureHelpService).view()?.help.message ?? null;
    const nativeCalls = (power: boolean) =>
      plugin.wake.mock.calls.filter(([options]) => (options as { power: boolean }).power === power);
    const forgetCalls = () => {
      plugin.wake.mockClear();
      api.wake.mockClear();
      api.powerOn.mockClear();
    };
    /** Every request to turn a TV on stays open until its TV answers; the others end as the test says. */
    const holdPowerOn = (others: () => Promise<typeof REACHABLE>) => {
      const answers = new Map<string, (status: typeof REACHABLE) => void>();
      plugin.wake.mockImplementation(((options: { id: string; power: boolean }) =>
        options.power ? new Promise((done) => answers.set(options.id, done)) : others()) as never);
      return answers;
    };
    const away = () => Promise.reject(nativeError('unreachable'));
    /** Two TVs of the account, both paired on this phone, with the PC on and none of them answering yet. */
    const startWithTwo = async () => {
      plugin.has('n2', 'Quarto');
      api.tvs.mockResolvedValue([makeTv('casa', { isDefault: true }), makeTv('quarto')]);
      const answers = holdPowerOn(away);
      await start('casa', AGENT_HOT);
      await TestBed.inject(PhoneTvs).keep(
        { id: 'n2', family: 'android', name: 'Quarto' },
        'quarto',
      );
      await settle();
      forgetCalls();
      return answers;
    };

    it('the calls of the screen itself ask neither the phone nor the PC', async () => {
      const answers = holdPowerOn(away);
      await start('casa', AGENT_HOT);
      forgetCalls();
      const asked = store.wake();
      await settle();
      void store.wake(false);
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('pageshow'));
      await settle();
      expect(nativeCalls(false)).toHaveLength(0);
      expect(api.wake).not.toHaveBeenCalled();
      expect(store.status()).toBe('tv-waking');
      answers.get('n1')!({ ...REACHABLE, turnOn: 'on' });
      await asked;
      expect(store.status()).toBe('hot');
      expect(nativeCalls(true)).toHaveLength(1);
      expect(api.powerOn).not.toHaveBeenCalled();
    });

    it('a call of the screen that was already open does not go on to the PC', async () => {
      await start('casa', AGENT_HOT);
      let refuse!: (error: Error) => void;
      const answers = holdPowerOn(() => new Promise((_, reject) => (refuse = reject)));
      forgetCalls();
      const warming = store.wake(false);
      await settle();
      const asked = store.wake();
      await settle();
      refuse(nativeError('unreachable'));
      await warming;
      expect(api.wake).not.toHaveBeenCalled();
      answers.get('n1')!({ ...REACHABLE, turnOn: 'on' });
      await asked;
    });

    it('the end of the wait of the page says it is uncertain, once, and leaves the PC out', async () => {
      holdPowerOn(away);
      await start('casa', AGENT_HOT);
      forgetCalls();
      const shown = vi.spyOn(TestBed.inject(FailureHelpService), 'open');
      TestBed.inject(PhoneTvs).powerOnMs = 5;
      await store.wake();
      await settle();
      expect(api.powerOn).not.toHaveBeenCalled();
      expect(api.wake).not.toHaveBeenCalled();
      expect(advice()).toBe(uncertain);
      expect(shown).toHaveBeenCalledTimes(1);
      expect(store.notice()).toBeNull();
    });

    it.each(['uncertain', 'failed'])('"%s" does not prove that nothing was sent', async (code) => {
      await start('casa', AGENT_HOT);
      forgetCalls();
      plugin.wake.mockRejectedValue(nativeError(code));
      await store.wake();
      expect(api.powerOn).not.toHaveBeenCalled();
      expect(advice()).toBe(uncertain);
    });

    it.each(['unreachable', 'no_address', 'no_network'])(
      '"%s" leaves the request to the PC',
      async (code) => {
        await start('casa', AGENT_HOT);
        forgetCalls();
        api.powerOn.mockResolvedValue('on');
        plugin.wake.mockRejectedValue(nativeError(code));
        await store.wake();
        expect(api.powerOn).toHaveBeenCalledTimes(1);
        expect(advice()).toBeNull();
      },
    );

    it.each(['busy', 'expired'])(
      '"%s" refused before the wake started leaves the request to the PC',
      async (code) => {
        await start('casa', AGENT_HOT);
        forgetCalls();
        api.powerOn.mockResolvedValue('on');
        plugin.wake.mockRejectedValue(nativeError(code));
        await store.wake();
        expect(api.powerOn).toHaveBeenCalledTimes(1);
      },
    );

    it('a refused wake leaves the PC out while another wake of the TV is open', async () => {
      await start('casa', AGENT_HOT);
      forgetCalls();
      plugin.wake.mockImplementation(((options: { power: boolean }) =>
        options.power
          ? Promise.reject(nativeError('busy'))
          : new Promise(() => undefined)) as never);
      void store.wake(false);
      await settle();
      await store.wake();
      expect(nativeCalls(true)).toHaveLength(1);
      expect(api.powerOn).not.toHaveBeenCalled();
    });

    it('a wake the app dropped because the page was hidden leaves the PC out', async () => {
      await start('casa', AGENT_HOT);
      forgetCalls();
      let refuse!: (error: Error) => void;
      plugin.wake.mockReturnValue(new Promise((_, reject) => (refuse = reject)));
      const asked = store.wake();
      await settle();
      const show = (value: string) => {
        Object.defineProperty(document, 'visibilityState', { value, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      show('hidden');
      show('visible');
      refuse(nativeError('expired'));
      await asked;
      expect(api.powerOn).not.toHaveBeenCalled();
    });

    it('a later poll leaves the PC out while the overdue wake of the app is still open', async () => {
      let answer!: (status: typeof REACHABLE) => void;
      await start('casa', AGENT_HOT);
      forgetCalls();
      const phones = TestBed.inject(PhoneTvs);
      phones.powerOnMs = 5;
      phones.wakeMs = 5;
      plugin.wake.mockImplementation(
        ((options: { power: boolean }) =>
          new Promise((done) => {
            if (options.power) answer = done;
          })) as never,
      );
      await store.wake();
      await store.wake(false);
      await store.wake();
      expect(api.wake).not.toHaveBeenCalled();
      expect(api.powerOn).not.toHaveBeenCalled();
      expect(plugin.wake).toHaveBeenCalledTimes(1);

      answer({ ...REACHABLE, turnOn: 'on' });
      await settle();
      plugin.wake.mockResolvedValue(REACHABLE);
      await store.wake(false);
      expect(plugin.wake).toHaveBeenCalledTimes(2);
    });

    it('another TV chosen during the wait is opened and turned on', async () => {
      const answers = await startWithTwo();
      const first = store.wake();
      await settle();
      store.selectTv('quarto');
      await settle();
      expect(plugin.wake).toHaveBeenCalledWith({ id: 'n2', power: false });
      expect(store.status()).not.toBe('tv-waking');
      const second = store.wake();
      await settle();
      expect(plugin.wake).toHaveBeenLastCalledWith({ id: 'n2', power: true });
      answers.get('n1')!({ ...REACHABLE, turnOn: 'still_off' });
      await first;
      expect(advice()).toBeNull();
      expect(store.status()).toBe('tv-waking');
      answers.get('n2')!({ ...REACHABLE, turnOn: 'on' });
      await second;
      expect(store.status()).toBe('hot');
    });

    it('the TV chosen again during its own wait is not asked a second time', async () => {
      const answers = await startWithTwo();
      const first = store.wake();
      await settle();
      store.selectTv('quarto');
      await settle();
      forgetCalls();
      store.selectTv('casa');
      await settle();
      const again = store.wake();
      await settle();
      expect(plugin.wake).not.toHaveBeenCalled();
      expect(api.wake).not.toHaveBeenCalled();
      expect(store.status()).toBe('tv-waking');
      answers.get('n1')!({ ...REACHABLE, turnOn: 'on' });
      await Promise.all([first, again]);
      expect(store.status()).toBe('hot');
      expect(store.notice()).toEqual({ kind: 'info', text: 'TV ligada' });
      expect(api.powerOn).not.toHaveBeenCalled();
    });

    it('another account that enters during the wait can turn its TV on', async () => {
      const answers = holdPowerOn(away);
      await start('casa', AGENT_HOT);
      const first = store.wake();
      await settle();
      TestBed.inject(SessionState).setUser({
        id: '2',
        email: '2@example.com',
        displayName: '2',
        role: 'owner',
      });
      // The first one notices the account; the second one brings its list.
      await settle();
      await settle();
      forgetCalls();
      await store.wake();
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      answers.get('n1')!({ ...REACHABLE, turnOn: 'still_off' });
      await first;
      expect(advice()).toBeNull();
    });
  });

  it('opens an app by the phone without waking the PC, and tells the phone which app it is', async () => {
    await start('casa', AGENT_HOT);
    await store.launch(makeShortcut(2));
    expect(api.launch).toHaveBeenCalledWith('s2', 'pacote.app2');
    expect(api.presence).not.toHaveBeenCalled();
  });

  it('asks the PC for what only it does, and says why when it is off', async () => {
    await start('casa', AGENT_HOT);
    api.cleanup.mockRejectedValue(
      new HttpErrorResponse({
        status: 503,
        error: { type: 'https://uniover.app/problems/agent-offline', status: 503 },
      }),
    );
    expect(await store.cleanup()).toBe(false);
    expect(api.presence).toHaveBeenCalledTimes(1);
    // The PC is off, but the remote goes on by the phone.
    expect(store.status()).toBe('hot');
    expect(store.canSend()).toBe(true);
  });

  describe('that only the phone knows', () => {
    beforeEach(() => {
      localStorage.setItem(
        'uniover.tv.selected.1',
        JSON.stringify({ id: 'phone:n1', isDefault: false }),
      );
    });

    it('is in the list next to the ones of the account and opens no stream of the server', async () => {
      await start(null);
      expect(store.tvs()?.map((tv) => tv.id)).toEqual(['casa', 'phone:n1']);
      expect(store.selectedTv()?.id).toBe('phone:n1');
      expect(store.status()).toBe('hot');
      expect(open).not.toHaveBeenCalled();
      expect(api.wake).not.toHaveBeenCalled();
      store.selectTv('casa');
      expect(open).toHaveBeenCalledTimes(1);
    });

    it('works when the server does not give the list', async () => {
      api.tvs.mockRejectedValue(new HttpErrorResponse({ status: 500 }));
      await start(null);
      expect(store.selectedTv()?.id).toBe('phone:n1');
      expect(store.canSend()).toBe(true);
    });

    it('offers another try when the app cannot read its TVs, and stays on the same TV', async () => {
      plugin.list.mockRejectedValue(nativeError('failed'));
      await start(null);
      expect(store.status()).toBe('unresponsive');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toBe('O controle não recebeu resposta. Tente de novo.');
      expect(TestBed.inject(TvSelection).tvId()).toBe('phone:n1');
      plugin.list.mockResolvedValue({
        tvs: [{ ...REACHABLE, id: 'n1', family: 'android', name: 'Sala' }],
      });
      await store.refresh();
      await store.wake();
      await settle();
      expect(store.selectedTv()?.id).toBe('phone:n1');
      expect(store.status()).toBe('hot');
    });

    it('says when the TV does not answer, and a tap still tries', async () => {
      plugin.wake.mockRejectedValue(nativeError('unreachable'));
      await start(null);
      expect(store.status()).toBe('tv-off');
      expect(store.canSend()).toBe(true);
    });

    it('asks to pair again when the TV does not accept the phone', async () => {
      plugin.wake.mockRejectedValue(nativeError('not_paired'));
      await start(null);
      expect(store.status()).toBe('not-paired');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toBe('A TV não está pareada.');
    });

    it('says how to allow the local network', async () => {
      plugin.wake.mockRejectedValue(nativeError('permission'));
      await start(null);
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toContain('dispositivos da rede');
    });
  });

  describe('with no answer from the server', () => {
    const USER = { id: '1', email: '1@example.com', displayName: '1', role: 'owner' };
    const casa = makeTv('casa', { isDefault: true });
    const quarto = makeTv('quarto');

    /** What an earlier visit of `account` left on this device. */
    const seen = (account: string, list: TvSummary[], tvId?: string) => {
      localStorage.setItem(tvListStorageKey(account), JSON.stringify({ items: list }));
      if (tvId) {
        const stored = { id: tvId, isDefault: tvId === 'casa' };
        localStorage.setItem(tvSelectedStorageKey(account), JSON.stringify(stored));
      }
      new TvStateCache(document).save(account, tvId === 'casa' ? null : (tvId ?? null), {
        state: AGENT_HOT,
        seenAt: 1,
        shortcuts: [makeShortcut(1), makeShortcut(2)],
      });
    };
    const fail = () => {
      const error = new HttpErrorResponse({ status: 0 });
      for (const fn of Object.values(api)) fn.mockRejectedValue(error);
    };

    beforeEach(fail);

    it('turns the controls on for the only TV of the phone, with nothing else known', async () => {
      await start(null);
      expect(store.selectedTv()?.id).toBe('phone:n1');
      expect(store.canSend()).toBe(true);
      expect(store.status()).toBe('hot');
    });

    it.each(['ok', 'offline'] as const)(
      'shows the last list and shortcuts before any answer (server %s)',
      async (server) => {
        serverState.set(server);
        seen('1', [casa, quarto], 'casa');
        // No answer at all: neither a value nor a failure.
        for (const fn of Object.values(api)) fn.mockReturnValue(new Promise(() => undefined));
        localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: 'casa' }));
        store = TestBed.inject(TvStore);
        store.start();
        await settle();
        expect(store.tvs()?.map((tv) => tv.id)).toEqual(['casa', 'quarto']);
        expect(store.shortcuts()).toHaveLength(2);
        expect(store.canSend()).toBe(true);
        expect(await Promise.race([store.sendKey('OK'), 'sent'])).toBe('sent');
        expect(api.sendKey).toHaveBeenCalledWith('OK');
      },
    );

    it('stays on the same TV, with the same shortcuts, when the server answers', async () => {
      serverState.set('offline');
      seen('1', [casa, quarto], 'casa');
      await start('casa');
      const shown = store.shortcuts();
      const opened = open.mock.calls.length;
      api.tvs.mockResolvedValue([casa, quarto]);
      api.shortcuts.mockResolvedValue([makeShortcut(1), makeShortcut(2)]);
      api.state.mockResolvedValue(AGENT_HOT);
      serverState.set('ok');
      await store.refresh();
      await settle();
      expect(store.selectedTv()?.id).toBe('casa');
      expect(store.shortcuts()).toEqual(shown);
      expect(store.status()).toBe('hot');
      expect(open).toHaveBeenCalledTimes(opened);
    });

    it('does not choose a TV only of the phone while the server may still give the list', async () => {
      let answer!: (list: TvSummary[]) => void;
      api.tvs.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      await start(null);
      expect(store.tvs()).toBeNull();
      answer([casa]);
      await settle();
      expect(store.selectedTv()?.id).toBe('casa');
      expect(store.tvs()?.map((tv) => tv.id)).toEqual(['casa', 'phone:n1']);
    });

    it('keeps the list the server gave for the next time', async () => {
      api.tvs.mockResolvedValue([casa, quarto]);
      await start(null);
      const kept = JSON.parse(localStorage.getItem(tvListStorageKey('1'))!) as {
        items: TvSummary[];
      };
      expect(kept.items.map((tv) => tv.id)).toEqual(['casa', 'quarto']);
    });

    it('waits for the server when the TV in use is not in the last list', async () => {
      seen('1', [casa], 'nova');
      await start('casa');
      expect(store.tvs()).toBeNull();
      expect(TestBed.inject(TvSelection).tvId()).toBe('nova');
    });

    it('shows only the TVs of the account of the session', async () => {
      seen('1', [casa, quarto], 'casa');
      seen('2', [makeTv('praia', { isDefault: true })], 'praia');
      await start('casa');
      expect(store.tvs()).toHaveLength(2);
      TestBed.inject(SessionState).setUser({ ...USER, id: '2' });
      TestBed.tick();
      expect(store.tvs()).toBeNull();
      expect(store.shortcuts()).toBeNull();
      expect(store.canSend()).toBe(false);
      await settle();
      expect(store.tvs()).toBeNull();
      expect(store.canSend()).toBe(false);
    });

    it('opens the TV another account paired on this phone, with its own list', async () => {
      serverState.set('offline');
      seen('1', [casa, quarto], 'casa');
      seen('2', [makeTv('praia', { isDefault: true })], 'praia');
      localStorage.setItem(phoneTvsStorageKey('2'), JSON.stringify({ n1: 'praia' }));
      await start('casa');
      TestBed.inject(SessionState).setUser({ ...USER, id: '2' });
      TestBed.tick();
      await settle();
      expect(store.tvs()?.map((tv) => tv.id)).toEqual(['praia']);
      expect(store.canSend()).toBe(true);
    });

    it('has no controls signed out, nor before any TV is paired', async () => {
      serverState.set('offline');
      await start('casa');
      TestBed.inject(SessionState).clear();
      await settle();
      expect(store.canSend()).toBe(false);
      expect(store.tvs()).toBeNull();
      localStorage.removeItem(phoneTvsStorageKey('1'));
      TestBed.inject(SessionState).setUser(USER);
      await settle();
      expect(store.canSend()).toBe(false);
      expect(store.status()).toBe('offline');
    });

    it('waits for the TV before saying there is no network, and offers another try without it', async () => {
      serverState.set('offline');
      seen('1', [casa], 'casa');
      let answer!: (error: Error) => void;
      plugin.wake.mockReturnValue(new Promise((_, reject) => (answer = reject)));
      await start('casa');
      expect(store.status()).toBe('loading');
      answer(nativeError('unreachable'));
      await settle();
      expect(store.status()).toBe('tv-off');
      expect(store.canSend()).toBe(false);
      plugin.wake.mockResolvedValue(REACHABLE);
      await store.wake();
      expect(store.canSend()).toBe(true);
    });
  });

  it('asks to pair the TV of the account again only when the PC is not there for it', async () => {
    plugin.wake.mockRejectedValue(nativeError('not_paired'));
    await start('casa');
    expect(store.status()).toBe('not-paired');
    events.next({ type: 'tv.state', data: JSON.stringify(AGENT_HOT), lastEventId: '' });
    expect(store.status()).toBe('hot');
  });
});
