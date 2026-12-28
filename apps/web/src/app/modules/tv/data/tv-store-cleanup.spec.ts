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
    sendKey: vi.fn(),
    sendText: vi.fn(),
    powerOff: vi.fn(),
    powerSchedule: vi.fn(),
    savePowerSchedule: vi.fn(),
    cancelPowerSchedule: vi.fn(),
    launch: vi.fn(),
    openSettings: vi.fn(),
    cleanup: vi.fn(),
    latestCleanup: vi.fn(),
    refreshShortcuts: vi.fn(),
    updateShortcut: vi.fn(),
    reorderShortcuts: vi.fn(),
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
  /** A conta de quase todos os testes; os de troca de conta usam outras. */
  const ACCOUNT = '1';
  const identify = (id: string) =>
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@example.com`,
      displayName: id,
      role: 'owner',
    });
  const configure = () =>
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: StreamService, useValue: { open } },
        { provide: ConnectivityService, useValue: { online, serverState, quiet: () => false } },
      ],
    });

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
    api.state.mockResolvedValue({
      power: 'on',
      volume: 22,
      app: null,
      connection: 'hot',
      agentOnline: true,
      updatedAt: '2026-10-19T14:02:00Z',
    });
    api.shortcuts.mockResolvedValue([shortcut(1), shortcut(2)]);
    api.wake.mockResolvedValue(undefined);
    api.powerOn.mockResolvedValue('on');
    api.presence.mockResolvedValue(undefined);
    api.sendKey.mockResolvedValue(undefined);
    api.sendText.mockResolvedValue(undefined);
    api.powerOff.mockResolvedValue('sent');
    api.powerSchedule.mockResolvedValue({ active: null, last: null });
    api.savePowerSchedule.mockResolvedValue(null);
    api.cancelPowerSchedule.mockResolvedValue(undefined);
    api.launch.mockResolvedValue(undefined);
    api.openSettings.mockResolvedValue(undefined);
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
    api.refreshShortcuts.mockResolvedValue(undefined);
    configure();
    // Cada conta tem o próprio último estado guardado: sem conta identificada nada se guarda nem se lê.
    identify(ACCOUNT);
    store = TestBed.inject(TvStore);
  });

  afterEach(() => {
    store.stop();
    vi.useRealTimers();
    // A conta identificada deixa dicas no armazenamento, que os outros arquivos de teste dividem.
    localStorage.clear();
  });

  describe('cleanup', () => {
    it('asks the API once and confirms it in three words, with no numbers', async () => {
      await started();
      await expect(store.cleanup()).resolves.toBe(true);
      expect(api.cleanup).toHaveBeenCalledTimes(1);
      expect(store.notice()).toEqual({ kind: 'info', text: 'TV limpa.' });
      expect(store.cleaning()).toBe(false);
    });

    it('keeps the last cleanup result for the control to show', async () => {
      await started();
      await store.cleanup();
      expect(store.lastCleanup()?.freedMb).toBe(383);
      expect(store.lastCleanup()?.at).toBeInstanceOf(Date);
    });

    describe('the last one the PC reports', () => {
      const report = {
        startedAt: '2026-10-19T13:00:00Z',
        result: 'skipped',
        freedMb: null,
        reason: 'tv_in_use',
      };

      it('is shown when the remote opens, with the reason it was skipped', async () => {
        api.latestCleanup.mockResolvedValue(report);
        await started();
        expect(store.lastCleanup()).toEqual({
          at: new Date(report.startedAt),
          freedMb: null,
          result: 'skipped',
          reason: 'tv_in_use',
        });
      });

      it.each([
        ['ended in another way', { result: 'failed' }],
        ['has no readable date', { startedAt: 'ontem' }],
      ])('is not shown when it %s', async (_name, change) => {
        api.latestCleanup.mockResolvedValue({ ...report, ...change });
        await started();
        expect(api.latestCleanup).toHaveBeenCalledTimes(1);
        expect(store.lastCleanup()).toBeNull();
      });
    });

    it('is "cleaning" while it waits and the rest of the control keeps working', async () => {
      await started();
      let finish: (value: unknown) => void = () => undefined;
      api.cleanup.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      const pending = store.cleanup();
      expect(store.cleaning()).toBe(true);
      // Uma tecla enviada no meio da limpeza passa normalmente (nada trava).
      await expect(store.sendKey('HOME')).resolves.toBe(true);
      expect(api.sendKey).toHaveBeenCalledTimes(1);
      expect(store.canSend()).toBe(true);
      finish({
        ok: true,
        latencyMs: 1,
        closedApps: 0,
        freedMb: null,
        memoryBeforeMb: null,
        memoryAfterMb: null,
        failedSteps: [],
      });
      await expect(pending).resolves.toBe(true);
      expect(store.cleaning()).toBe(false);
    });

    it('one request at a time: a second one while it runs does nothing', async () => {
      await started();
      let finish: (value: unknown) => void = () => undefined;
      api.cleanup.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
      const first = store.cleanup();
      await expect(store.cleanup()).resolves.toBe(false);
      expect(api.cleanup).toHaveBeenCalledTimes(1);
      finish({
        ok: true,
        latencyMs: 1,
        closedApps: 1,
        freedMb: null,
        memoryBeforeMb: null,
        memoryAfterMb: null,
        failedSteps: [],
      });
      await first;
      // Terminada a primeira, outra pode ser pedida.
      await expect(store.cleanup()).resolves.toBe(true);
      expect(api.cleanup).toHaveBeenCalledTimes(2);
    });

    it('does not call the API while the remote cannot send', async () => {
      await started();
      online.set(false);
      await expect(store.cleanup()).resolves.toBe(false);
      expect(api.cleanup).not.toHaveBeenCalled();
      expect(store.cleaning()).toBe(false);
    });

    it('does not call the API without an agent', async () => {
      await started();
      emit('tv.state', { ...hot, agentOnline: false, connection: 'disconnected' });
      await flush();
      expect(store.canSend()).toBe(false);
      await expect(store.cleanup()).resolves.toBe(false);
      expect(api.cleanup).not.toHaveBeenCalled();
    });

    it('says when there was nothing to close', async () => {
      await started();
      api.cleanup.mockResolvedValueOnce({
        ok: true,
        latencyMs: 1,
        closedApps: 0,
        freedMb: 3,
        memoryBeforeMb: 500,
        memoryAfterMb: 503,
        failedSteps: [],
      });
      await store.cleanup();
      expect(store.notice()?.text).toBe('TV limpa.');
    });

    it('shows each error with a useful message, once, and never repeats the request', async () => {
      await started();
      api.cleanup.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 502,
          error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'adb_unreachable' },
        }),
      );
      await expect(store.cleanup()).resolves.toBe(false);
      expect(help()?.help.title).toBe('TV Fora do Ar');
      expect(help()?.help.message).toBe('A TV não respondeu. Veja se está ligada.');

      api.cleanup.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.cleanup();
      expect(help()?.help.message).toBe('A limpeza demorou. Confira a TV.');

      api.cleanup.mockRejectedValueOnce(problem(409, 'cleanup-in-progress'));
      await store.cleanup();
      expect(help()?.help.message).toBe('A limpeza já está em andamento.');

      api.cleanup.mockRejectedValueOnce(problem(429, 'rate-limited', { 'Retry-After': '4' }));
      await store.cleanup();
      expect(help()?.help.message).toBe('Toques demais. Espere um pouco.');

      expect(api.cleanup).toHaveBeenCalledTimes(4);
      expect(store.cleaning()).toBe(false);
    });

    it('learns the agent is off when the server says so', async () => {
      await started();
      api.cleanup.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.cleanup();
      expect(help()?.help.title).toBe('PC Desligado');
      expect(help()?.help.message).toBe('O PC está desligado ou sem internet.');
      expect(store.state()?.agentOnline).toBe(false);
      expect(store.canSend()).toBe(false);
    });
  });
});
