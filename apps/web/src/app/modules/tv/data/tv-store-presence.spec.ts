import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { TvApi } from './tv-api';
import { TvStore } from './tv-store';
import { TvShortcut } from './tv-types';

const PROBLEM = 'https://uniover.app/problems/';

const problem = (status: number, kind = '', headers: Record<string, string> = {}) =>
  new HttpErrorResponse({
    status,
    headers: new HttpHeaders(headers),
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

const shortcut = (position: number, overrides: Partial<TvShortcut> = {}): TvShortcut => ({
  id: `s${position}`,
  position,
  package: `pacote.${position}`,
  tvLabel: null,
  customLabel: null,
  enabled: true,
  installed: true,
  iconDataUri: null,
  ...overrides,
});

describe('TvStore presence', () => {
  const online = signal(true);
  const serverState = signal<ServerState>('ok');
  let events: Subject<StreamEvent>;
  const api = {
    tvs: vi.fn(),
    state: vi.fn(),
    shortcuts: vi.fn(),
    wake: vi.fn(),
    presence: vi.fn(),
    launch: vi.fn(),
    cleanup: vi.fn(),
    latestCleanup: vi.fn(),
    powerSchedule: vi.fn(),
  };
  let store: TvStore;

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
    for (const fn of Object.values(api)) fn.mockReset();
    api.state.mockResolvedValue(hot);
    api.shortcuts.mockResolvedValue([shortcut(1), shortcut(2)]);
    api.wake.mockResolvedValue(undefined);
    api.presence.mockResolvedValue(undefined);
    api.powerSchedule.mockResolvedValue({ active: null, last: null });
    api.launch.mockResolvedValue(undefined);
    api.cleanup.mockResolvedValue({
      ok: true,
      latencyMs: 9000,
      closedApps: 6,
      freedMb: 383,
      memoryBeforeMb: 214,
      memoryAfterMb: 597,
      failedSteps: [],
    });
    api.latestCleanup.mockResolvedValue(null);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: StreamService, useValue: { open: () => events.asObservable() } },
        { provide: ConnectivityService, useValue: { online, serverState, quiet: () => false } },
      ],
    });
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

  describe('presence only after a touch', () => {
    const touch = (type: 'pointerdown' | 'keydown' = 'pointerdown') =>
      document.dispatchEvent(new Event(type));

    it('sends nothing on its own, however long a visible page stays open', async () => {
      await started();
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(api.presence).not.toHaveBeenCalled();
    });

    it('signals on a touch and on a key press, at most once every 5 seconds', async () => {
      await started();
      touch();
      await flush();
      expect(api.presence).toHaveBeenCalledTimes(1);
      touch('keydown');
      touch();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(api.presence).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      touch();
      await flush();
      expect(api.presence).toHaveBeenCalledTimes(2);
    });

    it('never signals from a hidden page, even on a touch', async () => {
      await started();
      setVisibility('hidden');
      touch();
      await flush();
      expect(api.presence).not.toHaveBeenCalled();
      setVisibility('visible');
      await flush();
      expect(api.presence).not.toHaveBeenCalled(); // voltar a ficar visível não é um toque
    });

    it('does not signal for a state that is not "visible" (prerender), only for "visible"', async () => {
      Object.defineProperty(document, 'visibilityState', {
        value: 'prerender',
        configurable: true,
      });
      await started();
      touch();
      await flush();
      expect(api.presence).not.toHaveBeenCalled();
    });

    it('stops on stop(): the listeners are gone', async () => {
      await started();
      store.stop();
      touch();
      touch('keydown');
      await flush();
      expect(api.presence).not.toHaveBeenCalled();
    });

    it('does not signal while the agent is known to be offline, and signals again once it is back', async () => {
      const down = { ...hot, agentOnline: false, connection: 'disconnected' };
      api.state.mockResolvedValue(down);
      await started();
      emit('tv.state', down);
      touch();
      await flush();
      expect(api.presence).not.toHaveBeenCalled();
      api.state.mockResolvedValue(hot);
      emit('tv.state', hot);
      touch();
      await flush();
      expect(api.presence).toHaveBeenCalledTimes(1);
    });

    it('a failed signal is silent: no notice, and a later touch still goes', async () => {
      api.presence.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await started();
      touch();
      await flush();
      expect(store.notice()).toBeNull();
      await vi.advanceTimersByTimeAsync(5_000);
      touch();
      await flush();
      expect(api.presence).toHaveBeenCalledTimes(2);
      expect(store.notice()).toBeNull();
    });

    it('opening an app signals first, then launches (the agent may need to reconnect)', async () => {
      const order: string[] = [];
      api.presence.mockImplementation(async () => void order.push('presence'));
      api.launch.mockImplementation(async () => void order.push('launch'));
      await started();
      await store.launch(shortcut(1));
      expect(order).toEqual(['presence', 'launch']);
    });

    it('opening an app right after the pointerdown waits for the presence already on its way', async () => {
      const order: string[] = [];
      let release: () => void = () => undefined;
      api.presence.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = () => {
              order.push('presence-done');
              resolve();
            };
          }),
      );
      api.launch.mockImplementation(async () => void order.push('launch'));
      await started();
      touch(); // o toque real: o `pointerdown` já manda a presença (ainda a caminho)
      const launching = store.launch(shortcut(1));
      await flush();
      expect(api.presence).toHaveBeenCalledTimes(1); // a segunda chamada não manda outra...
      expect(api.launch).not.toHaveBeenCalled(); // ...e espera a primeira terminar
      release();
      await launching;
      expect(order).toEqual(['presence-done', 'launch']);
    });

    it('cleaning right after the pointerdown waits for the presence already on its way', async () => {
      const order: string[] = [];
      let release: () => void = () => undefined;
      api.presence.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = () => {
              order.push('presence-done');
              resolve();
            };
          }),
      );
      await started();
      touch();
      const cleaning = store.cleanup();
      await flush();
      expect(api.cleanup).not.toHaveBeenCalled();
      release();
      await cleaning;
      expect(order[0]).toBe('presence-done');
      expect(api.cleanup).toHaveBeenCalledTimes(1);
    });

    it('opening an app does not wait more than a moment for a presence the gateway is holding', async () => {
      const order: string[] = [];
      api.presence.mockImplementation(() => new Promise<void>(() => undefined)); // o gateway segura o sinal
      api.launch.mockImplementation(async () => void order.push('launch'));
      await started();
      const launching = store.launch(shortcut(1));
      await flush();
      expect(api.launch).not.toHaveBeenCalled(); // ainda dentro do prazo
      await vi.advanceTimersByTimeAsync(1_500);
      await launching;
      expect(order).toEqual(['launch']);
      expect(api.presence).toHaveBeenCalledTimes(1); // o sinal segue a caminho; nada é reenviado
    });

    it('cleaning the TV signals first, then cleans', async () => {
      const order: string[] = [];
      api.presence.mockImplementation(async () => void order.push('presence'));
      api.cleanup.mockImplementation(async () => {
        order.push('cleanup');
        return {
          closedApps: 0,
          memoryBeforeMb: null,
          memoryAfterMb: null,
          freedMb: null,
          failedSteps: [],
          at: '2026-10-19T14:02:00Z',
        };
      });
      await started();
      await store.cleanup();
      expect(order.slice(0, 2)).toEqual(['presence', 'cleanup']);
    });
  });
});
