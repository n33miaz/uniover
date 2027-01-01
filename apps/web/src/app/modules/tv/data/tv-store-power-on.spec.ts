import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvApi } from './tv-api';
import { TvStore } from './tv-store';
import { TvShortcut, parseState } from './tv-types';

const PROBLEM = 'https://uniover.app/problems/';

const problem = (status: number, kind = '') =>
  new HttpErrorResponse({
    status,
    headers: new HttpHeaders({}),
    error: { type: kind ? PROBLEM + kind : undefined, status },
  });

const hot = {
  power: 'on',
  volume: 22,
  app: null,
  connection: 'hot',
  agentOnline: true,
  updatedAt: '2026-10-19T14:02:00Z',
};

const shortcut = (position: number): TvShortcut => ({
  id: `s${position}`,
  position,
  package: `pacote.${position}`,
  tvLabel: null,
  customLabel: null,
  enabled: true,
  installed: true,
  iconDataUri: null,
});

describe('TvStore', () => {
  const online = signal(true);
  const serverState = signal<ServerState>('ok');
  let events: Subject<StreamEvent>;
  let open: ReturnType<typeof vi.fn>;
  const api = {
    tvs: vi.fn(),
    state: vi.fn(),
    shortcuts: vi.fn(),
    wake: vi.fn(),
    powerOn: vi.fn(),
    presence: vi.fn(),
    powerSchedule: vi.fn(),
    latestCleanup: vi.fn(),
  };
  let store: TvStore;
  /** A folha de ajuda que a falha abriu: o aviso passageiro de erro deixou de existir. */
  const help = () => TestBed.inject(FailureHelpService).view();

  const setVisibility = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const emit = (type: string, data: unknown = '') =>
    events.next({
      type,
      data: typeof data === 'string' ? data : JSON.stringify(data),
      lastEventId: '',
    });
  const flush = () => vi.advanceTimersByTimeAsync(0);
  const started = async () => {
    store.start();
    await flush();
  };

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    vi.setSystemTime(new Date(2026, 9, 19, 14, 30));
    localStorage.clear();
    sessionStorage.clear();
    online.set(true);
    serverState.set('ok');
    setVisibility('visible');
    events = new Subject<StreamEvent>();
    open = vi.fn(() => events.asObservable());
    for (const fn of Object.values(api)) fn.mockReset();
    api.state.mockResolvedValue(hot);
    api.shortcuts.mockResolvedValue([shortcut(1), shortcut(2)]);
    api.wake.mockResolvedValue(undefined);
    api.powerOn.mockResolvedValue('on');
    api.presence.mockResolvedValue(undefined);
    api.powerSchedule.mockResolvedValue({ active: null, last: null });
    api.latestCleanup.mockResolvedValue(null);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: StreamService, useValue: { open } },
        { provide: ConnectivityService, useValue: { online, serverState, quiet: () => false } },
      ],
    });
    // Cada conta tem o próprio último estado guardado: sem conta identificada nada se guarda nem se lê.
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
    store = TestBed.inject(TvStore);
  });

  afterEach(() => {
    store.stop();
    vi.useRealTimers();
    // A conta identificada deixa dicas no armazenamento, que os outros arquivos de teste dividem.
    localStorage.clear();
  });

  describe('turning the TV on', () => {
    const off = { ...hot, power: 'off', link: { version: 1, state: 'tv_off' } };
    /** An answer still open, and what closes it. */
    const deferred = () => {
      let resolve!: (outcome: string) => void;
      const promise = new Promise<string>((done) => (resolve = done));
      return { promise, resolve };
    };

    /** The screen open on a TV that is off, with nothing counted yet. */
    const startedOff = async () => {
      api.state.mockResolvedValue(parseState(off));
      await started();
      expect(store.status()).toBe('tv-off');
      api.wake.mockClear();
      api.state.mockClear();
    };

    it('a touch sends one request to turn it on and none to warm the session', async () => {
      await startedOff();
      await store.wake();
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      expect(api.wake).not.toHaveBeenCalled();
    });

    it('no call of the screen itself turns it on: opening, the round, the return and the network', async () => {
      await startedOff();
      const wakesAfter = async (happens: () => unknown) => {
        api.wake.mockClear();
        await happens();
        await flush();
        expect(api.wake).toHaveBeenCalled();
      };
      await wakesAfter(() => vi.advanceTimersByTimeAsync(120_000));
      await wakesAfter(() => {
        setVisibility('hidden');
        setVisibility('visible');
      });
      await wakesAfter(() => window.dispatchEvent(new Event('online')));
      await wakesAfter(() => {
        store.stop();
        store.start();
      });
      emit('tv.state', { ...off, connection: 'disconnected' });
      emit('tv.state', off);
      emit('error');
      emit('open');
      await flush();
      expect(api.powerOn).not.toHaveBeenCalled();
    });

    it.each(['on', 'already_on'])('"%s" reads the state again', async (outcome) => {
      await startedOff();
      api.powerOn.mockResolvedValue(outcome);
      api.state.mockResolvedValue(hot);
      await store.wake();
      await flush();
      expect(api.state).toHaveBeenCalledTimes(1);
      expect(store.status()).toBe('hot');
      expect(store.notice()).toBeNull();
    });

    it('"waking" shows the TV turning on until the wait ends, and the true state after it', async () => {
      await startedOff();
      api.powerOn.mockResolvedValue('waking');
      await store.wake();
      await flush();
      expect(store.expectedPower()).toBe('on');
      expect(api.state).not.toHaveBeenCalled();
      expect(store.notice()).toBeNull();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(store.expectedPower()).toBeNull();
      expect(store.status()).toBe('tv-off');
    });

    it('"waking" does not undo a newer state that came by the stream', async () => {
      await startedOff();
      const gate = deferred();
      api.powerOn.mockReturnValue(gate.promise);
      const asked = store.wake();
      emit('tv.state', hot);
      gate.resolve('waking');
      await asked;
      expect(store.status()).toBe('hot');
    });

    it('"uncertain" says that the TV did not answer, without blaming the PC', async () => {
      await startedOff();
      api.powerOn.mockResolvedValue('uncertain');
      await store.wake();
      expect(store.notice()).toEqual({
        kind: 'error',
        text: 'A TV não respondeu se está ligada.',
      });
      expect(store.status()).toBe('tv-off');
      expect(help()).toBeNull();
    });

    it('an answer without a result says that the PC needs an update', async () => {
      await startedOff();
      api.powerOn.mockResolvedValue(null);
      await store.wake();
      await flush();
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      expect(api.wake).not.toHaveBeenCalled();
      expect(api.state).not.toHaveBeenCalled();
      expect(store.status()).toBe('tv-off');
      expect(store.expectedPower()).toBeNull();
      expect(store.notice()).toEqual({
        kind: 'error',
        text: 'Este computador precisa de uma atualização para fazer isso.',
      });
      expect(help()).toBeNull();
    });

    it.each([
      ['is on and does not reach the TV', { connection: 'disconnected' }, true],
      ['is off', { connection: 'disconnected', agentOnline: false }, false],
      ['is not paired with the TV', { connection: 'not_paired' }, false],
    ])('can be tried by a PC that %s: %s', async (_, over, expected) => {
      api.state.mockResolvedValue(parseState({ ...hot, ...over }));
      await started();
      expect(store.canTurnOn()).toBe(expected);
    });

    it('cannot be tried before the PC was read, nor without the network', async () => {
      api.state.mockReturnValue(new Promise(() => undefined));
      await started();
      await vi.advanceTimersByTimeAsync(9_000);
      expect(store.status()).toBe('unresponsive');
      expect(store.canTurnOn()).toBe(false);
      emit('tv.state', { ...hot, connection: 'disconnected' });
      expect(store.canTurnOn()).toBe(true);
      online.set(false);
      expect(store.canTurnOn()).toBe(false);
    });

    it('two touches in a row send one request, and a later one sends another', async () => {
      await startedOff();
      const gate = deferred();
      api.powerOn.mockReturnValueOnce(gate.promise);
      const touches = [store.wake(), store.wake()];
      await flush();
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      gate.resolve('on');
      await Promise.all(touches);
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      await store.wake();
      expect(api.powerOn).toHaveBeenCalledTimes(2);
    });

    it('a failure is shown when a person asked and stays silent when the screen did', async () => {
      await startedOff();
      api.wake.mockRejectedValue(problem(504, 'agent-timeout'));
      await store.wake(false);
      expect(help()).toBeNull();
      api.powerOn.mockRejectedValue(problem(504, 'agent-timeout'));
      await store.wake();
      expect(help()?.help.message).toBe('A TV não respondeu a tempo.');
      expect(api.powerOn).toHaveBeenCalledTimes(1);
    });

    it('an answer for the TV of before changes nothing, and the new one can be turned on', async () => {
      const tv = { isDefault: false, agentSlug: null, kind: 'android', online: true };
      api.tvs.mockResolvedValue([
        { ...tv, id: 'sala', name: 'Sala', isDefault: true, capabilities: [] },
        { ...tv, id: 'quarto', name: 'Quarto', capabilities: [] },
      ]);
      await startedOff();
      const gate = deferred();
      api.powerOn.mockReturnValueOnce(gate.promise);
      const first = store.wake();
      store.selectTv('quarto');
      await flush();
      await store.wake();
      expect(api.powerOn).toHaveBeenCalledTimes(2);
      gate.resolve('uncertain');
      await first;
      expect(store.notice()).toBeNull();
    });
  });
});
