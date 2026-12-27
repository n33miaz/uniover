import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { SessionState } from '../../../core/session/session-state';
import { QUIET_DROP_MS } from '../../../core/status/quiet-drop';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvAdbPermission } from './tv-adb-permission';
import { TvApi } from './tv-api';
import { TvSelection } from './tv-selection';
import {
  ICONS_CACHE_MAX_CHARS,
  QUIET_SHORTCUTS_REFRESH_MS,
  TvStore,
  isValidTvText,
  tvIconsCacheKey,
  tvIconsStamp,
  tvStateCacheKey,
} from './tv-store';
import { TvShortcut, TvSummary, parseState } from './tv-types';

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

  describe('opening', () => {
    it('opens the stream on the plain events path and loads state, shortcuts and wakes', async () => {
      await started();
      expect(open).toHaveBeenCalledTimes(1);
      const [path, types] = open.mock.calls[0];
      expect(path).toBe('/api/v1/tv/events');
      expect(path).not.toMatch(/token|\?/);
      expect(types).toEqual(expect.arrayContaining(['tv.state', 'tv.shortcuts', 'tv.watchdog']));
      expect(api.state).toHaveBeenCalledTimes(1);
      expect(api.shortcuts).toHaveBeenCalledTimes(1);
      expect(api.wake).toHaveBeenCalledTimes(1);
      expect(store.state()?.volume).toBe(22);
      expect(store.shortcuts()?.map((item) => item.position)).toEqual([1, 2]);
      expect(store.status()).toBe('hot');
    });

    it('starts only once', async () => {
      await started();
      store.start();
      await flush();
      expect(open).toHaveBeenCalledTimes(1);
      expect(api.wake).toHaveBeenCalledTimes(1);
    });
  });

  describe('link state', () => {
    const linked = (state: string, extra: Record<string, unknown> = {}) => ({
      ...hot,
      ...extra,
      link: { version: 1, state },
    });
    /** O que a API serve já passado pelo `parseState`, como o `TvApi` entrega. */
    const read = (state: string, extra: Record<string, unknown> = {}) =>
      parseState(linked(state, extra))!;
    const pending = () => {
      let resolve!: (value: unknown) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
      return { promise, resolve, reject };
    };

    beforeEach(() => {
      api.state.mockResolvedValue(read('ready'));
    });

    it('shows what the read says and follows the stream', async () => {
      expect(store.linkState()).toBeNull();
      await started();
      expect(store.linkState()).toBe('ready');
      emit('tv.state', linked('tv_off', { power: 'off' }));
      expect(store.linkState()).toBe('tv_off');
      emit('tv.state', linked('pc_offline', { agentOnline: false }));
      expect(store.linkState()).toBe('pc_offline');
    });

    it('never works the link out from the rest of the state', async () => {
      api.state.mockResolvedValue(parseState({ ...hot, power: 'off' }));
      await started();
      expect(store.state()?.power).toBe('off');
      expect(store.linkState()).toBeNull();
    });

    it('drops a read that answers after a newer state came by the stream', async () => {
      const slow = pending();
      api.state.mockReturnValueOnce(slow.promise);
      await started();
      emit('tv.state', linked('tv_off', { volume: 30 }));
      slow.resolve(read('ready'));
      await flush();
      expect(store.linkState()).toBe('tv_off');
      expect(store.state()?.volume).toBe(30);
    });

    it('drops an older read that answers after a newer one', async () => {
      await started();
      const older = pending();
      const newer = pending();
      api.state.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const first = store.refresh();
      const second = store.refresh();
      newer.resolve(read('tv_standby'));
      await flush();
      older.resolve(read('ready'));
      await Promise.all([first, second]);
      expect(store.linkState()).toBe('tv_standby');
    });

    it('applies reads that answer in the order they were asked', async () => {
      await started();
      const older = pending();
      const newer = pending();
      api.state.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const first = store.refresh();
      const second = store.refresh();
      older.resolve(read('tv_off'));
      await flush();
      expect(store.linkState()).toBe('tv_off');
      newer.resolve(read('tv_sleep'));
      await Promise.all([first, second]);
      expect(store.linkState()).toBe('tv_sleep');
    });

    it('keeps the last link when a read fails', async () => {
      await started();
      api.state.mockRejectedValue(problem(500));
      await store.refresh();
      expect(store.linkState()).toBe('ready');
    });

    it('ignores a read that fails late with the PC off, after the stream said it is back', async () => {
      await started();
      const slow = pending();
      api.state.mockReturnValueOnce(slow.promise);
      const reading = store.refresh();
      emit('tv.state', linked('ready'));
      slow.reject(problem(503, 'agent-offline'));
      await reading;
      expect(store.linkState()).toBe('ready');
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
    });

    it('ignores a command that fails late with the PC off, after a newer state', async () => {
      await started();
      const slow = pending();
      api.sendKey.mockReturnValueOnce(slow.promise);
      const sending = store.sendKey('MUTE');
      emit('tv.state', linked('tv_off'));
      slow.reject(problem(503, 'agent-offline'));
      expect(await sending).toBe(false);
      expect(store.linkState()).toBe('tv_off');
      expect(store.canSend()).toBe(true);
      expect(help()?.help.title).toBe('PC Desligado');
    });

    it('stops vouching for the old link when a command confirms the PC is off', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.sendKey('MUTE');
      expect(store.status()).toBe('agent-off');
      expect(store.linkState()).toBeNull();
    });

    /** Uma TV que aceita os três comandos (abrir a tela de rede exige que o agente o declare). */
    const startedWithSettingsTv = async () => {
      api.tvs.mockResolvedValue([
        {
          id: 'sala',
          name: 'Sala',
          isDefault: true,
          agentSlug: null,
          kind: 'android',
          online: true,
          capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'],
        } satisfies TvSummary,
      ]);
      await started();
    };
    const afterPresence = [
      ['launch', () => store.launch(shortcut(1)), api.launch],
      ['openSettings', () => store.openSettings('WIFI'), api.openSettings],
      ['cleanup', () => store.cleanup(), api.cleanup],
    ] as const;

    it.each(afterPresence)(
      '%s: a failure is newer than a state that came while waiting for presence',
      async (_name, command, request) => {
        await startedWithSettingsTv();
        const signal = pending();
        api.presence.mockReturnValueOnce(signal.promise);
        request.mockRejectedValueOnce(problem(503, 'agent-offline'));
        const sending = command();
        await flush();
        expect(request).not.toHaveBeenCalled();
        emit('tv.state', linked('ready'));
        signal.resolve(undefined);
        expect(await sending).toBe(false);
        expect(request).toHaveBeenCalledTimes(1);
        expect(store.status()).toBe('agent-off');
        expect(store.linkState()).toBeNull();
        expect(store.canSend()).toBe(false);
      },
    );

    it.each(afterPresence)(
      '%s: a state that came with the request in flight is newer than its failure',
      async (_name, command, request) => {
        await startedWithSettingsTv();
        const slow = pending();
        request.mockReturnValueOnce(slow.promise);
        const sending = command();
        await flush();
        expect(request).toHaveBeenCalledTimes(1);
        emit('tv.state', linked('tv_off'));
        slow.reject(problem(503, 'agent-offline'));
        expect(await sending).toBe(false);
        expect(store.linkState()).toBe('tv_off');
        expect(store.canSend()).toBe(true);
      },
    );

    it('does not let a read asked before that confirmation bring the old link back', async () => {
      await started();
      const slow = pending();
      api.state.mockReturnValueOnce(slow.promise);
      const reading = store.refresh();
      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.sendKey('MUTE');
      slow.resolve(read('ready'));
      await reading;
      expect(store.status()).toBe('agent-off');
      expect(store.linkState()).toBeNull();
    });

    it('claims nothing while the device is without network, and never revives a stored link', async () => {
      await started();
      online.set(false);
      expect(store.linkState()).toBeNull();
      store.stop();

      TestBed.resetTestingModule();
      configure();
      identify(ACCOUNT);
      store = TestBed.inject(TvStore);
      await started();
      expect(store.state()).not.toBeNull();
      online.set(true);
      expect(store.linkState()).toBeNull();
    });

    it('does not bring the old link back after a drop, until a new read or event confirms it', async () => {
      await started();
      const asked = pending();
      api.state.mockReturnValueOnce(asked.promise);
      const reading = store.refresh();
      online.set(false);
      TestBed.tick();
      online.set(true);
      TestBed.tick();
      expect(store.linkState()).toBeNull();

      // Pedida antes da queda: o resto do estado vale, o elo não.
      asked.resolve(read('ready', { volume: 31 }));
      await reading;
      expect(store.state()?.volume).toBe(31);
      expect(store.linkState()).toBeNull();

      api.state.mockRejectedValueOnce(problem(500));
      await store.refresh();
      expect(store.linkState()).toBeNull();

      await store.refresh();
      expect(store.linkState()).toBe('ready');

      serverState.set('offline');
      TestBed.tick();
      serverState.set('ok');
      TestBed.tick();
      expect(store.linkState()).toBeNull();
      emit('tv.state', linked('tv_off'));
      expect(store.linkState()).toBe('tv_off');
    });

    it('does not carry the link of the previous TV to the next one', async () => {
      const tv = (id: string, isDefault = false): TvSummary => ({
        id,
        name: id,
        isDefault,
        agentSlug: null,
        kind: 'android',
        online: true,
        capabilities: [],
      });
      api.tvs.mockResolvedValue([tv('casa', true), tv('amigo')]);
      await started();
      expect(store.linkState()).toBe('ready');
      const late = pending();
      const next = pending();
      api.state.mockReturnValueOnce(late.promise).mockReturnValueOnce(next.promise);
      const reading = store.refresh();

      store.selectTv('amigo');
      expect(store.linkState()).toBeNull();
      late.resolve(read('tv_sleep'));
      await reading;
      expect(store.linkState()).toBeNull();
      next.resolve(read('pc_offline', { agentOnline: false }));
      await flush();
      expect(store.linkState()).toBe('pc_offline');
    });
  });

  describe('state by SSE', () => {
    it('follows the state events', async () => {
      await started();
      emit('tv.state', { ...hot, volume: 30 });
      expect(store.state()?.volume).toBe(30);
      expect(store.streamStatus()).toBe('live');
    });

    it('"hibernating" is "controle dormindo" and the buttons still work (the first command reconnects)', async () => {
      api.state.mockResolvedValue({ ...hot, connection: 'hibernating' });
      await started();
      // O dono pediu verde "mesmo quando estiver dormindo": a sessão dormindo sai verde (hot), logo na leitura...
      expect(store.state()?.connection).toBe('hibernating');
      expect(store.lastKnownStatus()).toBe('hibernating');
      expect(store.status()).toBe('hot');
      // ...depois do prazo do acordar, e também quando o evento "dormindo" chega depois de uma leitura "ligada".
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.status()).toBe('hot');
      emit('tv.state', hot);
      emit('tv.state', { ...hot, connection: 'hibernating' });
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toBeNull();
    });

    it('"waking" says the TV is turning on, keeps the buttons working and clears when the session opens', async () => {
      await started();
      emit('tv.state', { ...hot, connection: 'waking' });
      expect(store.lastKnownStatus()).toBe('tv-waking');
      expect(store.status()).toBe('tv-waking');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toContain('TV ligando');
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
      expect(store.disabledReason()).toBeNull();
    });

    it('a connection kind this version does not know is "reconnecting", not "agent off"', async () => {
      await started();
      emit('tv.state', { ...hot, connection: 'algo-novo' });
      expect(store.lastKnownStatus()).toBe('loading');
      expect(store.status()).toBe('loading');
      expect(store.canSend()).toBe(true);
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
    });

    it('"not_paired" blocks the buttons and clears when the session opens again', async () => {
      await started();
      emit('tv.state', { ...hot, connection: 'not_paired' });
      expect(store.status()).toBe('not-paired');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toBe('A TV não está pareada.');
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
    });

    it('an offline agent is "agent-off" and disables the buttons with a reason', async () => {
      await started();
      emit('tv.state', { ...hot, agentOnline: false, connection: 'disconnected', volume: null });
      expect(store.status()).toBe('agent-off');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toContain('computador que controla a TV está desligado');
      expect(store.state()?.volume).toBeNull();
    });

    it('an online agent without a TV session is "tv-unreachable": buttons stay on and the reason says why', async () => {
      await started();
      emit('tv.state', { ...hot, connection: 'disconnected', power: 'unknown' });
      expect(store.status()).toBe('tv-unreachable');
      expect(store.lastKnownStatus()).toBe('tv-unreachable');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toBe('Não alcançamos a TV');
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
      expect(store.disabledReason()).toBeNull();
    });

    describe('the PC is up and the TV only waits for "Permitir" on its screen', () => {
      const down = { ...hot, connection: 'disconnected', power: 'unknown' };
      const waiting = [{ tvId: 'tv-a', name: 'Sala' }];
      const tv = {
        id: 'tv-a',
        name: 'Sala',
        isDefault: true,
        agentSlug: 'sala',
        kind: 'samsung',
        online: true,
        capabilities: [],
      };
      const unreachable = new HttpErrorResponse({
        status: 502,
        error: { type: `${PROBLEM}command-failed`, agentError: 'TV_UNREACHABLE' },
      });
      let permission: TvPermissionService;
      let refresh: ReturnType<typeof vi.spyOn>;

      beforeEach(() => {
        permission = TestBed.inject(TvPermissionService);
        refresh = vi.spyOn(permission, 'refresh').mockResolvedValue(undefined);
        api.tvs.mockResolvedValue([tv]);
      });

      it('says the permission is missing instead of the network, and follows the late notice', async () => {
        await started();
        expect(refresh).not.toHaveBeenCalled();
        emit('tv.state', down);
        expect(refresh).toHaveBeenCalledTimes(1);
        expect(store.status()).toBe('tv-unreachable');

        // O aviso da falta de permissão pode chegar à API depois do "sem a TV": a conferência seguinte o acha.
        refresh.mockImplementation(async () => permission.pending.set(waiting));
        await vi.advanceTimersByTimeAsync(15_000);
        expect(store.status()).toBe('permission-needed');
        expect(store.disabledReason()).toBe('Falta escolher Permitir na tela da TV.');
        expect(store.canSend()).toBe(true);
      });

      it('recovers by itself when the TV connects, and stops asking', async () => {
        permission.pending.set(waiting);
        await started();
        emit('tv.state', down);
        expect(store.status()).toBe('permission-needed');
        refresh.mockImplementation(async () => permission.pending.set([]));
        emit('tv.state', hot);
        expect(store.status()).toBe('hot');
        expect(permission.current()).toBeNull();
        const calls = refresh.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(refresh).toHaveBeenCalledTimes(calls);
      });

      it('another TV waiting does not change what this one shows', async () => {
        permission.pending.set([{ tvId: 'tv-b', name: 'Quarto' }]);
        await started();
        emit('tv.state', down);
        expect(store.status()).toBe('tv-unreachable');
      });

      it('asks nothing with the PC off or after the screen closes', async () => {
        await started();
        emit('tv.state', { ...down, agentOnline: false });
        expect(refresh).not.toHaveBeenCalled();
        emit('tv.state', down);
        expect(refresh).toHaveBeenCalledTimes(1);
        store.stop();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(refresh).toHaveBeenCalledTimes(1);
      });

      it('the action opens the sheet again, also after "Depois"', async () => {
        permission.pending.set(waiting);
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', down);
        expect(permission.current()).toBeNull();
        store.askPermission();
        expect(permission.current()).toEqual(waiting[0]);
      });

      it('the action opens nothing for an account that only sees the TV', async () => {
        TestBed.inject(SessionState).setUser({
          id: ACCOUNT,
          email: 'ana@example.com',
          displayName: 'Ana',
          role: 'guest',
          permissions: ['module:tv'],
        });
        const reopen = vi.spyOn(permission, 'reopen');
        await started();
        emit('tv.state', down);
        expect(store.selectedTv()?.id).toBe('tv-a');
        store.askPermission();
        expect(reopen).not.toHaveBeenCalled();
      });

      it('a key that fails opens the permission sheet, with no help sheet on top', async () => {
        permission.pending.set(waiting);
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', down);
        api.sendKey.mockRejectedValue(unreachable);
        await store.sendKey('OK');
        expect(permission.current()).toEqual(waiting[0]);
        expect(help()).toBeNull();
        // Com a folha da permissão já aberta, outra falha também não põe nada por cima.
        api.sendKey.mockRejectedValue(problem(504, 'agent-timeout'));
        await store.sendKey('OK');
        expect(help()).toBeNull();
      });

      it('a command refused with tv_permission_needed reads the list and opens the sheet at once, even after "Depois"', async () => {
        const needed = new HttpErrorResponse({
          status: 502,
          error: { type: `${PROBLEM}command-failed`, agentError: 'tv_permission_needed' },
        });
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', { ...hot });
        refresh.mockImplementation(async () => permission.pending.set(waiting));
        api.sendKey.mockRejectedValue(needed);
        await store.sendKey('OK');
        await vi.advanceTimersByTimeAsync(0);
        expect(refresh).toHaveBeenCalled();
        expect(permission.current()).toEqual(waiting[0]);
        expect(help()).toBeNull();
      });

      it('a tv_permission_needed answer the list does not confirm falls back to the help sheet', async () => {
        const needed = new HttpErrorResponse({
          status: 502,
          error: { type: `${PROBLEM}command-failed`, agentError: 'tv_permission_needed' },
        });
        await started();
        emit('tv.state', { ...hot });
        api.sendKey.mockRejectedValue(needed);
        await store.sendKey('OK');
        await vi.advanceTimersByTimeAsync(0);
        expect(permission.current()).toBeNull();
        expect(help()).not.toBeNull();
      });

      it('nothing asks the TV by itself when the sheet opens', async () => {
        permission.pending.set(waiting);
        const ask = vi.spyOn(permission, 'ask');
        await started();
        emit('tv.state', down);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(permission.current()).toEqual(waiting[0]);
        expect(ask).not.toHaveBeenCalled();
      });

      it('an account that cannot ask the TV reads what is missing in the help sheet', async () => {
        TestBed.inject(SessionState).setUser({
          id: ACCOUNT,
          email: 'guest@example.com',
          displayName: 'guest',
          role: 'guest',
          permissions: ['module:tv', 'tv:launch'],
        });
        permission.pending.set(waiting);
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', down);
        api.launch.mockRejectedValueOnce(unreachable);
        await store.launch(shortcut(1));
        expect(permission.current()).toBeNull();
        expect(help()?.help.message).toBe('Falta escolher Permitir na tela da TV.');
        expect(help()?.canRetry).toBe(false);
      });

      it('the permission sheet takes the place of a help sheet that was already open', async () => {
        await started();
        emit('tv.state', down);
        api.sendKey.mockRejectedValue(unreachable);
        await store.sendKey('OK');
        expect(help()?.help.title).toBe('TV Fora do Ar');
        permission.pending.set(waiting);
        TestBed.tick();
        expect(permission.current()).toEqual(waiting[0]);
        expect(help()).toBeNull();
      });

      it('a key that fails after leaving the remote does not bring the permission sheet back', async () => {
        permission.pending.set(waiting);
        permission.dismiss('tv-a');
        await started();
        emit('tv.state', down);
        let fail: (reason: unknown) => void = () => undefined;
        api.sendKey.mockReturnValueOnce(
          new Promise((_, reject) => {
            fail = reject;
          }),
        );
        const pending = store.sendKey('OK');
        store.stop();
        fail(unreachable);
        await pending;
        expect(permission.current()).toBeNull();
        expect(help()).toBeNull();
      });
    });

    describe('the account has the TV of another PC', () => {
      const tv = (id: string, overrides: Partial<TvSummary> = {}): TvSummary => ({
        id,
        name: id,
        isDefault: false,
        agentSlug: id,
        kind: 'samsung',
        online: true,
        capabilities: [],
        ...overrides,
      });
      const oldPc = tv('old', { isDefault: true, online: false });
      const newPc = tv('new');
      const off = { ...hot, agentOnline: false };

      it('keeps the default TV of the PC that is off, and offers the one that answers', async () => {
        api.tvs.mockResolvedValue([oldPc, newPc]);
        api.state.mockResolvedValue(parseState(off));
        await started();
        expect(store.status()).toBe('agent-off');
        expect(store.selectedTv()?.id).toBe('old');
        expect(store.otherTv()?.id).toBe('new');

        api.state.mockResolvedValue(parseState(hot));
        store.selectTv('new');
        await flush();
        expect(store.status()).toBe('hot');
        expect(store.otherTv()).toBeNull();
      });

      it('finds the TV of a PC installed while the remote was already open', async () => {
        api.tvs.mockResolvedValue([oldPc]);
        api.state.mockResolvedValue(parseState(off));
        await started();
        expect(store.otherTv()).toBeNull();
        api.tvs.mockResolvedValue([oldPc, newPc]);
        await vi.advanceTimersByTimeAsync(120_000);
        expect(store.selectedTv()?.id).toBe('old');
        expect(store.otherTv()?.id).toBe('new');
      });

      it('offers nothing while the TV in use answers, nor a TV that is out of reach too', async () => {
        api.tvs.mockResolvedValue([tv('old', { isDefault: true }), newPc]);
        await started();
        expect(store.status()).toBe('hot');
        expect(store.otherTv()).toBeNull();

        api.tvs.mockResolvedValue([oldPc, tv('new', { link: 'tv_unresponsive' })]);
        await store.refreshTvs();
        emit('tv.state', off);
        expect(store.status()).toBe('agent-off');
        expect(store.otherTv()).toBeNull();
      });
    });

    it('applies shortcut lists and ignores events it cannot read', async () => {
      await started();
      emit('tv.shortcuts', [shortcut(3), shortcut(1)]);
      expect(store.shortcuts()?.map((item) => item.position)).toEqual([1, 3]);
      emit('tv.shortcuts', 'lixo');
      emit('tv.state', 'lixo');
      expect(store.shortcuts()).toHaveLength(2);
      expect(store.state()?.volume).toBe(22);
    });

    it('shows "reconectando" only when the stream stays cut, and "live" when it opens again', async () => {
      await started();
      emit('open');
      emit('error');
      expect(store.streamStatus()).toBe('live');
      await vi.advanceTimersByTimeAsync(QUIET_DROP_MS);
      expect(store.streamStatus()).toBe('reconnecting');
      emit('open');
      expect(store.streamStatus()).toBe('live');
    });

    describe('while the server is replaced', () => {
      const off = { ...hot, agentOnline: false, connection: 'disconnected', volume: null };

      it('a PC the new server does not know yet is waited for: the state stays and is asked again soon', async () => {
        await started();
        emit('tv.state', hot);
        emit('error');
        emit('open');
        api.state.mockClear().mockResolvedValue(parseState(hot));
        emit('tv.state', off);
        expect(store.status()).toBe('hot');
        expect(store.canSend()).toBe(true);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(api.state).toHaveBeenCalledTimes(1);
        expect(store.status()).toBe('hot');
      });

      it('a PC that does not come back in the quiet time is off', async () => {
        await started();
        emit('tv.state', hot);
        emit('error');
        emit('open');
        api.state.mockResolvedValue(parseState(off));
        emit('tv.state', off);
        await vi.advanceTimersByTimeAsync(QUIET_DROP_MS - 1_000);
        expect(store.status()).toBe('hot');
        await vi.advanceTimersByTimeAsync(9_000);
        expect(store.status()).toBe('agent-off');
      });

      it('an error page of the proxy says nothing about the PC, and the read goes on by itself', async () => {
        api.state.mockRejectedValue(new HttpErrorResponse({ status: 503, error: '<html></html>' }));
        api.wake.mockRejectedValue(new HttpErrorResponse({ status: 503, error: '<html></html>' }));
        await started();
        expect(store.status()).toBe('loading');
        expect(store.canSend()).toBe(true);
        api.state.mockResolvedValue(parseState(hot));
        await vi.advanceTimersByTimeAsync(1_000);
        expect(store.status()).toBe('hot');
      });

      it('the read that goes on by itself waits for the page to be visible', async () => {
        api.state.mockRejectedValue(new HttpErrorResponse({ status: 503, error: '<html></html>' }));
        await started();
        setVisibility('hidden');
        api.state.mockClear().mockResolvedValue(parseState(hot));
        await vi.advanceTimersByTimeAsync(5_000);
        expect(api.state).not.toHaveBeenCalled();
        setVisibility('visible');
        await flush();
        expect(store.status()).toBe('hot');
      });

      it('without a drop the PC that goes off is shown at once', async () => {
        await started();
        emit('tv.state', hot);
        emit('tv.state', off);
        expect(store.status()).toBe('agent-off');
      });
    });

    it('turns the watchdog event into a note with the time', async () => {
      await started();
      expect(store.watchdogNote()).toBeNull();
      emit('tv.watchdog', {
        kind: 'repaired',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: new Date(2026, 9, 19, 14, 2).toISOString(),
      });
      expect(store.watchdogNote()).toBe('controle religado às 14:02');
      emit('tv.watchdog', {
        kind: 'repair_failed',
        severity: 'error',
        detail: '',
        attempts: 3,
        at: new Date(2026, 9, 19, 14, 5).toISOString(),
      });
      expect(store.watchdogNote()).toBe('reparo do controle falhou às 14:05');
      emit('tv.watchdog', {
        kind: 'port_closed',
        severity: 'warn',
        detail: '',
        attempts: 0,
        at: new Date(2026, 9, 19, 14, 6).toISOString(),
      });
      expect(store.watchdogNote()).toBeNull();
    });

    it('shows a repair in progress and clears it when it ends or times out', async () => {
      await started();
      emit('tv.watchdog', {
        kind: 'repair_started',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: new Date(2026, 9, 19, 14, 2).toISOString(),
      });
      expect(store.watchdogNote()).toBe('Religando o controle da TV (pode levar alguns minutos)');
      emit('tv.watchdog', {
        kind: 'repaired',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: new Date(2026, 9, 19, 14, 3).toISOString(),
      });
      expect(store.watchdogNote()).toBe('controle religado às 14:03');
      emit('tv.watchdog', {
        kind: 'repair_started',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: new Date(2026, 9, 19, 14, 4).toISOString(),
      });
      // O vigia do agente tem 4 min para religar: o aviso dura mais que isso e some depois.
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(store.watchdogNote()).toBe('Religando o controle da TV (pode levar alguns minutos)');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.watchdogNote()).toBeNull();
    });
  });

  describe('keys', () => {
    it('sends the key and never changes the state by itself', async () => {
      await started();
      await expect(store.sendKey('VOLUME_UP')).resolves.toBe(true);
      expect(api.sendKey).toHaveBeenCalledWith('VOLUME_UP');
      expect(store.state()?.volume).toBe(22);
      expect(store.inFlightKeys()).toBe(0);
    });

    it('counts every key that goes out, failed or not, for the header dot to blink', async () => {
      await started();
      expect(store.sentCount()).toBe(0);
      await store.sendKey('OK');
      expect(store.sentCount()).toBe(1);
      api.sendKey.mockRejectedValueOnce(problem(500));
      await store.sendKey('OK');
      expect(store.sentCount()).toBe(2);
    });

    describe('keys the TV cannot do', () => {
      const unsupported = () =>
        new HttpErrorResponse({
          status: 502,
          error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'unsupported' },
        });

      it('say in plain words that this device does not change the TV volume', async () => {
        await started();
        api.sendKey.mockRejectedValue(unsupported());
        await expect(store.sendKey('VOLUME_UP')).resolves.toBe(false);
        expect(store.notice()).toEqual({
          kind: 'error',
          text: 'Este aparelho não muda o volume da TV. Use o controle da TV.',
        });
        await store.sendKey('MUTE');
        expect(store.notice()?.text).toBe(
          'Este aparelho não muda o volume da TV. Use o controle da TV.',
        );
      });

      it('say in plain words that this TV does not change channels from the app', async () => {
        await started();
        api.sendKey.mockRejectedValue(unsupported());
        await store.sendKey('CHANNEL_DOWN');
        expect(store.notice()).toEqual({
          kind: 'error',
          text: 'Esta TV não troca de canal pelo app.',
        });
      });

      it('never show a code for other keys either', async () => {
        await started();
        api.sendKey.mockRejectedValue(unsupported());
        await store.sendKey('RED');
        expect(store.notice()).toEqual({ kind: 'error', text: 'Esta TV não tem essa tecla.' });
      });
    });

    describe('keys the PC dropped for arriving late', () => {
      const expired = () =>
        new HttpErrorResponse({
          status: 502,
          error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'expired' },
        });
      const LATE = 'Algumas teclas foram ignoradas.';

      it('stay silent while they are only one or two', async () => {
        await started();
        api.sendKey.mockRejectedValue(expired());
        await expect(store.sendKey('RIGHT')).resolves.toBe(false);
        await store.sendKey('RIGHT');
        expect(store.notice()).toBeNull();
      });

      it('warn once when three or more expire within five seconds', async () => {
        await started();
        api.sendKey.mockRejectedValue(expired());
        await store.sendKey('RIGHT');
        await vi.advanceTimersByTimeAsync(2000);
        await store.sendKey('RIGHT');
        await vi.advanceTimersByTimeAsync(2000);
        await store.sendKey('RIGHT');
        expect(store.notice()).toEqual({ kind: 'error', text: LATE });

        store.clearNotice();
        await store.sendKey('RIGHT');
        await store.sendKey('RIGHT');
        expect(store.notice()).toBeNull();
      });

      it('do not warn when they are spread out', async () => {
        await started();
        api.sendKey.mockRejectedValue(expired());
        for (let i = 0; i < 4; i++) {
          await store.sendKey('RIGHT');
          await vi.advanceTimersByTimeAsync(5100);
        }
        expect(store.notice()).toBeNull();
      });

      it('warn again for a new burst after a pause', async () => {
        await started();
        api.sendKey.mockRejectedValue(expired());
        for (let i = 0; i < 3; i++) await store.sendKey('RIGHT');
        store.clearNotice();
        await vi.advanceTimersByTimeAsync(6000);
        for (let i = 0; i < 3; i++) await store.sendKey('RIGHT');
        expect(store.notice()).toEqual({ kind: 'error', text: LATE });
      });
    });

    it('counts nothing when the key is not sent at all', async () => {
      await started();
      online.set(false);
      await store.sendKey('OK');
      expect(store.sentCount()).toBe(0);
    });

    it('counts keys waiting for an answer', async () => {
      await started();
      let release!: () => void;
      api.sendKey.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
      const pending = store.sendKey('UP');
      expect(store.inFlightKeys()).toBe(1);
      release();
      await pending;
      expect(store.inFlightKeys()).toBe(0);
    });

    it('does not send without network and says why, with the time of the last state', async () => {
      await started();
      online.set(false);
      expect(store.status()).toBe('offline');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toBe(
        'Sem rede: o controle precisa de internet. Estado visto às 14:30.',
      );
      await expect(store.sendKey('OK')).resolves.toBe(false);
      expect(api.sendKey).not.toHaveBeenCalled();
    });

    it('keeps the remote green and usable while the server is waking up: the tap goes out and waits', async () => {
      await started();
      serverState.set('waking');
      expect(store.status()).toBe('loading');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toBeNull();
      await expect(store.sendKey('OK')).resolves.toBe(true);
      expect(api.sendKey).toHaveBeenCalledTimes(1);
    });

    it('504 opens the help sheet once, with a retry, and does not repeat the request', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await expect(store.sendKey('OK')).resolves.toBe(false);
      expect(help()?.help.title).toBe('Sem Resposta');
      expect(help()?.help.message).toBe('A TV não respondeu a tempo.');
      expect(help()?.canRetry).toBe(true);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(api.sendKey).toHaveBeenCalledTimes(1);
    });

    it('503 agent-offline marks the agent as down and disables the buttons', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await expect(store.sendKey('OK')).resolves.toBe(false);
      expect(store.status()).toBe('agent-off');
      expect(store.canSend()).toBe(false);
      expect(store.state()?.volume).toBeNull();
      expect(api.sendKey).toHaveBeenCalledTimes(1);
    });

    it('429 shows one short text, without the wait time', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(429, 'rate-limited', { 'Retry-After': '9' }));
      await store.sendKey('OK');
      expect(help()?.help.message).toBe('Toques demais. Espere um pouco.');
    });

    it('502 shows the message of the agent code', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 502,
          error: { type: `${PROBLEM}command-failed`, agentError: 'TV_UNREACHABLE' },
        }),
      );
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('TV Fora do Ar');
      expect(help()?.help.message).toBe('A TV não respondeu. Veja se está ligada.');
    });

    it('keeps the help sheet open until the person closes it, and a new failure replaces it', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('Sem Resposta');
      // A folha não expira sozinha: quem a fecha é a pessoa.
      await vi.advanceTimersByTimeAsync(6_000);
      expect(help()).not.toBeNull();

      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('PC Desligado');
    });
  });

  describe('commands without an answer and coming back to the app', () => {
    it('a key that gets no answer for 3 s raises the "A TV não está respondendo" flag, and it goes away with the answer', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      let release!: () => void;
      api.sendKey.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
      const pending = store.sendKey('OK');
      await vi.advanceTimersByTimeAsync(2_900);
      expect(watch.isSlow('tv')).toBe(false);
      await vi.advanceTimersByTimeAsync(200);
      expect(watch.isSlow('tv')).toBe(true);
      release();
      await pending;
      expect(watch.isSlow('tv')).toBe(false);
      expect(store.notice()).toBeNull();
    });

    it('a key that answers in time never raises it', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      await store.sendKey('OK');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(watch.isSlow('tv')).toBe(false);
    });

    it('a key that fails clears the flag and still shows the failure (never silence when the command did not arrive)', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      let fail!: (error: unknown) => void;
      api.sendKey.mockReturnValueOnce(new Promise<void>((_, reject) => (fail = reject)));
      const pending = store.sendKey('OK');
      await vi.advanceTimersByTimeAsync(3_100);
      expect(watch.isSlow('tv')).toBe(true);
      fail(problem(504, 'agent-timeout'));
      await pending;
      expect(watch.isSlow('tv')).toBe(false);
      expect(help()?.help.title).toBe('Sem Resposta');
    });

    it('launching an app and opening settings are watched too', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      api.launch.mockReturnValueOnce(new Promise<void>(() => undefined));
      void store.launch(shortcut(1));
      await vi.advanceTimersByTimeAsync(3_100);
      expect(watch.isSlow('tv')).toBe(true);
    });

    it('a quiet app list refresh is never flagged as slow, while the one the person asks for is', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      let release!: () => void;
      const hold = () =>
        api.refreshShortcuts.mockReturnValueOnce(
          new Promise<void>((resolve) => (release = resolve)),
        );

      hold();
      const background = store.refreshShortcuts({ quiet: true });
      await vi.advanceTimersByTimeAsync(3_100);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(watch.isSlow('tv')).toBe(false);
      release();
      await expect(background).resolves.toBe(true);

      hold();
      const asked = store.refreshShortcuts();
      await vi.advanceTimersByTimeAsync(3_100);
      expect(watch.isSlow('tv')).toBe(true);
      release();
      await asked;
      expect(watch.isSlow('tv')).toBe(false);
    });

    describe('every action the person starts is watched from the tap', () => {
      const hang = () => new Promise<never>(() => undefined);
      const watch = () => TestBed.inject(SlowCommandWatch);

      it.each([
        ['refreshing the app list', () => api.refreshShortcuts, () => store.refreshShortcuts()],
        ['renaming a shortcut', () => api.updateShortcut, () => store.renameShortcut('s1', 'Meu')],
        [
          'toggling a shortcut',
          () => api.updateShortcut,
          () => store.setShortcutEnabled('s1', false),
        ],
        ['reordering the shortcuts', () => api.reorderShortcuts, () => store.reorder(['s2', 's1'])],
      ])(
        '%s that gets no answer raises the flag after 3 s and clears with the answer',
        async (_name, call, run) => {
          await started();
          let release!: (value?: unknown) => void;
          call().mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
          const pending = run();
          await vi.advanceTimersByTimeAsync(2_900);
          expect(watch().isSlow('tv')).toBe(false);
          await vi.advanceTimersByTimeAsync(300);
          expect(watch().isSlow('tv')).toBe(true);
          release([shortcut(1), shortcut(2)]);
          await pending;
          expect(watch().isSlow('tv')).toBe(false);
        },
      );

      it('opening the TV settings is watched too', async () => {
        api.tvs.mockResolvedValue([
          {
            id: 'sala',
            name: 'Sala',
            isDefault: true,
            agentSlug: null,
            kind: 'android',
            online: true,
            capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'],
          },
        ]);
        await started();
        api.openSettings.mockReturnValueOnce(hang());
        void store.openSettings('WIFI');
        await vi.advanceTimersByTimeAsync(3_100);
        expect(watch().isSlow('tv')).toBe(true);
      });

      it('cleaning the TV is flagged too, but only after its longer limit, and the flag clears when it ends', async () => {
        await started();
        let release!: () => void;
        api.cleanup.mockReturnValueOnce(
          new Promise((resolve) => (release = () => resolve({ ok: true }))),
        );
        const pending = store.cleanup();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(watch().isSlow('tv')).toBe(false);
        await vi.advanceTimersByTimeAsync(20_100);
        expect(watch().isSlow('tv')).toBe(true);
        release();
        await pending;
        expect(watch().isSlow('tv')).toBe(false);
      });

      it('powering off is flagged too, only after its longer limit', async () => {
        await started();
        api.powerOff.mockReturnValueOnce(hang());
        void store.powerOff();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(watch().isSlow('tv')).toBe(false);
        await vi.advanceTimersByTimeAsync(20_100);
        expect(watch().isSlow('tv')).toBe(true);
      });

      it('an action that fails clears the flag (the failure has its own text)', async () => {
        await started();
        let fail!: (error: unknown) => void;
        api.updateShortcut.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
        const pending = store.renameShortcut('s1', 'x');
        await vi.advanceTimersByTimeAsync(3_100);
        expect(watch().isSlow('tv')).toBe(true);
        fail(problem(500));
        await pending;
        expect(watch().isSlow('tv')).toBe(false);
      });

      it('the time counts from the tap, presence wait included: a hung presence signal does not hide the flag', async () => {
        await started();
        api.presence.mockReturnValue(hang());
        api.launch.mockReturnValueOnce(hang());
        void store.launch(shortcut(1));
        await vi.advanceTimersByTimeAsync(3_100);
        expect(watch().isSlow('tv')).toBe(true);
      });

      it('a cleaning stuck in the presence wait is flagged and does not leave the cleaning state stuck on failure', async () => {
        await started();
        api.presence.mockReturnValue(hang());
        api.cleanup.mockRejectedValueOnce(problem(504, 'agent-timeout'));
        await vi.advanceTimersByTimeAsync(0);
        const pending = store.cleanup();
        await vi.advanceTimersByTimeAsync(6_000);
        await pending;
        expect(store.cleaning()).toBe(false);
        expect(watch().isSlow('tv')).toBe(false);
      });
    });

    it('coming back with every request failing for lack of response shows no notice at all, and nothing is flagged', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      const noResponse = () => new HttpErrorResponse({ status: 0 });
      api.state.mockRejectedValue(noResponse());
      api.shortcuts.mockRejectedValue(noResponse());
      api.wake.mockRejectedValue(noResponse());
      api.tvs.mockRejectedValue(noResponse());
      api.presence.mockRejectedValue(noResponse());

      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(4_500);

      expect(store.notice()).toBeNull();
      expect(store.status()).not.toBe('offline');
      expect(watch.slowModules()).toEqual([]);
    });

    it('a command held by the grace period is flagged only when it ends', async () => {
      await started();
      const watch = TestBed.inject(SlowCommandWatch);
      setVisibility('hidden');
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(0);
      api.sendKey.mockReturnValueOnce(new Promise<void>(() => undefined));
      void store.sendKey('OK');
      await vi.advanceTimersByTimeAsync(3_100);
      expect(watch.isSlow('tv')).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(watch.isSlow('tv')).toBe(true);
    });

    it('a failed command is registered for the owner (module and kind only, never the message)', async () => {
      await started();
      const record = vi.spyOn(TestBed.inject(ClientTelemetry), 'record');
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(record).toHaveBeenCalledWith({
        kind: 'command-failure',
        module: 'tv',
        code: 'timeout',
      });
    });
  });

  describe('wake while visible', () => {
    it('wakes on opening and again every two minutes', async () => {
      await started();
      expect(api.wake).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(119_000);
      expect(api.wake).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(api.wake).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(3);
    });

    it('stops while the page is hidden and resumes (with a fresh read) when it is visible again', async () => {
      await started();
      setVisibility('hidden');
      await vi.advanceTimersByTimeAsync(600_000);
      expect(api.wake).toHaveBeenCalledTimes(1);

      setVisibility('visible');
      await flush();
      expect(api.wake).toHaveBeenCalledTimes(2);
      expect(api.state).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(3);
    });

    it('does not wake on a hidden page even if called', async () => {
      setVisibility('hidden');
      await started();
      expect(api.wake).not.toHaveBeenCalled();
    });

    it('stops everything on stop: no more wake, no stream, no listeners', async () => {
      await started();
      store.stop();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(api.wake).toHaveBeenCalledTimes(1);
      expect(events.observed).toBe(false);
      setVisibility('hidden');
      setVisibility('visible');
      await flush();
      expect(api.wake).toHaveBeenCalledTimes(1);
    });

    it('a notice on screen when the remote closes is gone when it opens again', async () => {
      await started();
      await store.powerOff();
      expect(store.notice()).not.toBeNull();
      store.stop();
      await vi.advanceTimersByTimeAsync(600_000);
      await started();
      expect(store.notice()).toBeNull();
    });

    it('a repair note on screen when the remote closes is gone when it opens again', async () => {
      await started();
      emit('tv.watchdog', {
        kind: 'repair_started',
        severity: 'info',
        detail: '',
        attempts: 1,
        at: '2026-10-19T14:30:00Z',
      });
      expect(store.watchdog()).not.toBeNull();
      store.stop();
      await vi.advanceTimersByTimeAsync(600_000);
      await started();
      expect(store.watchdog()).toBeNull();
    });

    it('does not call the server without network, and comes back when the network does', async () => {
      online.set(false);
      await started();
      expect(api.wake).not.toHaveBeenCalled();
      expect(api.state).not.toHaveBeenCalled();
      online.set(true);
      window.dispatchEvent(new Event('online'));
      await flush();
      expect(api.state).toHaveBeenCalledTimes(1);
      expect(api.wake).toHaveBeenCalledTimes(1);
    });

    it('a failed wake that says "no agent configured" is shown, and a later good one clears it', async () => {
      api.wake.mockRejectedValueOnce(problem(503, 'agent-not-configured'));
      api.state.mockResolvedValue({ ...hot, agentOnline: false, connection: 'disconnected' });
      await started();
      expect(store.status()).toBe('unconfigured');
      expect(store.canSend()).toBe(false);
      expect(store.disabledReason()).toContain('Nenhum computador foi configurado');

      // Enquanto o agente segue fora do ar nada é aquecido; quando ele volta, o estado limpa o aviso.
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(1);
      expect(store.status()).toBe('unconfigured');
      emit('tv.state', hot);
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
    });

    it('does not wake while the agent is known to be offline, and wakes again once it is back', async () => {
      const down = { ...hot, agentOnline: false, connection: 'disconnected' };
      api.state.mockResolvedValue(down);
      await started();
      emit('tv.state', down);
      await vi.advanceTimersByTimeAsync(240_000);
      expect(api.wake).toHaveBeenCalledTimes(1);
      api.state.mockResolvedValue(hot);
      emit('tv.state', hot);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(2);
    });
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

    it('"waking" shows the TV turning on until it answers or the wait ends', async () => {
      await startedOff();
      api.powerOn.mockResolvedValue('waking');
      await store.wake();
      await flush();
      expect(store.status()).toBe('tv-waking');
      expect(api.state).not.toHaveBeenCalled();
      expect(store.notice()).toBeNull();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(store.status()).toBe('unresponsive');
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

    it('a 202 changes nothing on the screen', async () => {
      await startedOff();
      api.powerOn.mockResolvedValue(null);
      await store.wake();
      await flush();
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      expect(api.wake).not.toHaveBeenCalled();
      expect(api.state).not.toHaveBeenCalled();
      expect(store.status()).toBe('tv-off');
      expect(store.notice()).toBeNull();
      expect(help()).toBeNull();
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

  describe('offline with a last seen state', () => {
    it('shows the cached state with the time it was seen, disabled', async () => {
      localStorage.setItem(
        tvStateCacheKey(ACCOUNT),
        JSON.stringify({
          state: { ...hot, connection: 'hibernating' },
          seenAt: new Date(2026, 9, 19, 13, 7).getTime(),
          shortcuts: [shortcut(1)],
        }),
      );
      online.set(false);
      await started();
      expect(store.state()?.connection).toBe('hibernating');
      expect(store.lastKnownStatus()).toBe('hibernating');
      expect(store.status()).toBe('offline');
      expect(store.seenAtText()).toBe('13:07');
      expect(store.disabledReason()).toContain('visto às 13:07');
      expect(store.shortcuts()).toHaveLength(1);
      expect(api.state).not.toHaveBeenCalled();
    });

    it('ignores a corrupt cache and a cache when there is network', async () => {
      localStorage.setItem(tvStateCacheKey(ACCOUNT), '{lixo');
      online.set(false);
      await started();
      expect(store.state()).toBeNull();
      expect(store.status()).toBe('offline');
    });
  });

  describe('app icons in the browser cache', () => {
    const STATE_KEY = tvStateCacheKey(ACCOUNT);
    const ICONS_KEY = tvIconsCacheKey(ACCOUNT);
    /** Um ícone do tamanho do teto da API: cerca de 44 mil caracteres. */
    const bigIcon = (seed: number) => `data:image/png;base64,${String(seed % 10).repeat(43_690)}`;
    const iconsStored = () =>
      JSON.parse(localStorage.getItem(ICONS_KEY) ?? '{}') as Record<string, string>;

    it('keeps the icons out of the state cache (rewritten at every volume change) and in a key of their own', async () => {
      await started();
      emit('tv.shortcuts', [
        shortcut(1, { iconDataUri: 'data:image/png;base64,AAAA' }),
        shortcut(2),
      ]);
      expect(iconsStored()).toEqual({ s1: 'data:image/png;base64,AAAA' });
      const cached = JSON.parse(localStorage.getItem(STATE_KEY)!);
      expect(cached.shortcuts.map((item: TvShortcut) => item.iconDataUri)).toEqual([null, null]);
      expect(localStorage.getItem(STATE_KEY)).not.toContain('AAAA');
      // A lista em uso na tela continua com o ícone.
      expect(store.shortcuts()?.[0].iconDataUri).toBe('data:image/png;base64,AAAA');
    });

    it('keeps the icon the TV already sent when a later list comes without it', async () => {
      await started();
      emit('tv.shortcuts', [shortcut(1, { iconDataUri: 'data:image/png;base64,AAAA' })]);
      emit('tv.shortcuts', [shortcut(1)]);
      expect(store.shortcuts()?.[0].iconDataUri).toBe('data:image/png;base64,AAAA');
      // A new icon from the TV still replaces the old one.
      emit('tv.shortcuts', [shortcut(1, { iconDataUri: 'data:image/png;base64,BBBB' })]);
      expect(store.shortcuts()?.[0].iconDataUri).toBe('data:image/png;base64,BBBB');
    });

    it('does not carry an icon over to another app in the same shortcut', async () => {
      await started();
      emit('tv.shortcuts', [shortcut(1, { iconDataUri: 'data:image/png;base64,AAAA' })]);
      emit('tv.shortcuts', [shortcut(1, { package: 'outro.app' })]);
      expect(store.shortcuts()?.[0].iconDataUri).toBeNull();
    });

    it('does not give a reused shortcut the icon of the app it held before when reopened offline', async () => {
      await started();
      emit('tv.state', hot);
      emit('tv.shortcuts', [shortcut(1, { iconDataUri: 'data:image/png;base64,AAAA' })]);
      // The icon key cannot be rewritten (storage full), while the small state cache still can.
      const original = Storage.prototype.setItem;
      const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === ICONS_KEY) throw new DOMException('full', 'QuotaExceededError');
        original.call(this, key, value);
      });
      emit('tv.shortcuts', [shortcut(1, { package: 'outro.app' })]);
      set.mockRestore();
      store.stop();

      TestBed.resetTestingModule();
      configure();
      identify(ACCOUNT);
      online.set(false);
      store = TestBed.inject(TvStore);
      await started();
      expect(store.shortcuts()?.[0].package).toBe('outro.app');
      expect(store.shortcuts()?.[0].iconDataUri).toBeNull();
    });

    it('writes the icons only when the list arrives, never again for a state change or the same list', async () => {
      const set = vi.spyOn(Storage.prototype, 'setItem');
      await started();
      const iconWrites = () => set.mock.calls.filter(([key]) => key === ICONS_KEY).length;
      emit('tv.shortcuts', [shortcut(1, { iconDataUri: bigIcon(1) })]);
      const written = iconWrites();
      expect(written).toBeGreaterThan(0);
      for (const volume of [23, 24, 25, 26]) emit('tv.state', { ...hot, volume });
      emit('tv.shortcuts', [shortcut(1, { iconDataUri: bigIcon(1) })]);
      expect(iconWrites()).toBe(written);
      set.mockRestore();
    });

    it('shows the cached icons when the app opens without network', async () => {
      const icons = JSON.stringify({ s2: 'data:image/png;base64,AAAA' });
      localStorage.setItem(
        STATE_KEY,
        JSON.stringify({
          state: hot,
          seenAt: new Date(2026, 9, 19, 13, 7).getTime(),
          shortcuts: [shortcut(1), shortcut(2)],
          icons: tvIconsStamp(icons),
        }),
      );
      localStorage.setItem(ICONS_KEY, icons);
      online.set(false);
      await started();
      expect(store.shortcuts()?.map((item) => item.iconDataUri)).toEqual([
        null,
        'data:image/png;base64,AAAA',
      ]);
    });

    it('opens without network with no icon when the saved icons are not the ones of the saved list', async () => {
      const icons = JSON.stringify({ s1: 'data:image/png;base64,AAAA' });
      const seed = (stamp?: string) => {
        localStorage.setItem(
          STATE_KEY,
          JSON.stringify({
            state: hot,
            seenAt: Date.now(),
            shortcuts: [shortcut(1)],
            icons: stamp,
          }),
        );
        localStorage.setItem(ICONS_KEY, icons);
      };
      // Saved before the stamp existed: nothing says which app the icon belongs to.
      seed();
      online.set(false);
      await started();
      expect(store.shortcuts()?.[0].iconDataUri).toBeNull();
      store.stop();

      // Saved for another list.
      seed(tvIconsStamp(JSON.stringify({ s1: 'data:image/png;base64,BBBB' })));
      TestBed.resetTestingModule();
      configure();
      identify(ACCOUNT);
      store = TestBed.inject(TvStore);
      await started();
      expect(store.shortcuts()?.[0].iconDataUri).toBeNull();
    });

    it('reads a row saved before the icons existed (no field at all) as "no icon"', async () => {
      const old: Partial<TvShortcut> = shortcut(1);
      delete old.iconDataUri;
      localStorage.setItem(
        STATE_KEY,
        JSON.stringify({ state: hot, seenAt: Date.now(), shortcuts: [old] }),
      );
      online.set(false);
      await started();
      expect(store.shortcuts()).toHaveLength(1);
      expect(store.shortcuts()?.[0].iconDataUri).toBeNull();
    });

    it('reads a cached shortcut saved before "installed" existed as installed when it was active, and not otherwise', async () => {
      const legacy = (position: number, enabled: boolean): Partial<TvShortcut> => {
        const item: Partial<TvShortcut> = shortcut(position, { enabled });
        delete item.installed;
        return item;
      };
      localStorage.setItem(
        STATE_KEY,
        JSON.stringify({
          state: hot,
          seenAt: Date.now(),
          shortcuts: [legacy(1, true), legacy(2, false)],
        }),
      );
      online.set(false);
      await started();
      expect(store.shortcuts()?.map((item) => item.installed)).toEqual([true, false]);
    });

    it('survives a corrupt icon cache: the shortcuts and the state still come back, just without icons', async () => {
      localStorage.setItem(
        STATE_KEY,
        JSON.stringify({ state: hot, seenAt: Date.now(), shortcuts: [shortcut(1)] }),
      );
      localStorage.setItem(ICONS_KEY, '{lixo');
      online.set(false);
      await started();
      expect(store.state()).not.toBeNull();
      expect(store.shortcuts()?.[0].iconDataUri).toBeNull();
    });

    it('stores a full list of 100 maximum-size icons within the cap, state included', async () => {
      await started();
      emit(
        'tv.shortcuts',
        Array.from({ length: 100 }, (_, index) =>
          shortcut(index + 1, { iconDataUri: bigIcon(index) }),
        ),
      );
      const stored = iconsStored();
      const chars = Object.values(stored).reduce((sum, uri) => sum + uri.length, 0);
      expect(chars).toBeLessThanOrEqual(ICONS_CACHE_MAX_CHARS);
      expect(Object.keys(stored).length).toBeGreaterThan(15);
      expect(Object.keys(stored).length).toBeLessThan(100);
      // O estado, que é o que vale sem rede, continua pequeno e gravado.
      expect(localStorage.getItem(STATE_KEY)!.length).toBeLessThan(30_000);
      // E a tela em uso tem os 100 ícones.
      expect(store.shortcuts()?.filter((item) => item.iconDataUri)).toHaveLength(100);
    });

    it('still keeps the state cache when the browser has no room for the icons', async () => {
      const original = Storage.prototype.setItem;
      const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === ICONS_KEY) throw new DOMException('cheio', 'QuotaExceededError');
        original.call(this, key, value);
      });
      await started();
      emit('tv.shortcuts', [shortcut(1, { iconDataUri: bigIcon(1) }), shortcut(2)]);
      expect(store.shortcuts()).toHaveLength(2);
      expect(JSON.parse(localStorage.getItem(STATE_KEY)!).shortcuts).toHaveLength(2);
      expect(localStorage.getItem(ICONS_KEY)).toBeNull();
      set.mockRestore();
    });
  });

  describe('power off', () => {
    it('asks once, with no passkey step, and tells the TV will not come back by itself', async () => {
      await started();
      await expect(store.powerOff()).resolves.toBeNull();
      expect(api.powerOff).toHaveBeenCalledTimes(1);
      expect(store.notice()?.text).toContain('Se o app não a ligar');
    });

    it('returns the failure so the sheet can show it, and never repeats the request', async () => {
      await started();
      api.powerOff.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      const failure = await store.powerOff();
      expect(failure?.kind).toBe('timeout');
      expect(failure?.message).toContain('A TV não respondeu a tempo');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.powerOff).toHaveBeenCalledTimes(1);
    });

    it('a 403 is just a failure: there is no step-up path', async () => {
      await started();
      api.powerOff.mockRejectedValueOnce(problem(403, 'step-up-required'));
      const failure = await store.powerOff();
      expect(failure).not.toBeNull();
      expect(api.powerOff).toHaveBeenCalledTimes(1);
    });

    describe('with an agent that powers off after reading', () => {
      const safeTv: TvSummary = {
        id: 'sala',
        name: 'Sala',
        isDefault: true,
        agentSlug: null,
        kind: 'android',
        online: true,
        capabilities: ['tv.remote', 'tv.kind.android', 'tv.power.off.v1'],
      };

      it('loads, changes and cancels only the schedule of the current TV', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        await started();
        const active = {
          id: 'agendamento',
          dueAtUtc: '2026-10-20T01:00:00Z',
          timeZone: 'America/Sao_Paulo',
          status: 'pending',
          result: null,
          reason: null,
          version: 1,
        };
        api.powerSchedule.mockResolvedValue({ active, last: null });
        await store.refreshPowerSchedule();
        expect(store.powerSchedule()).toEqual(active);
        expect(store.canSchedulePowerOff()).toBe(true);
        api.savePowerSchedule.mockResolvedValue({ ...active, version: 2 });
        await expect(
          store.savePowerSchedule('2026-10-20T02:00:00Z', 'America/Sao_Paulo'),
        ).resolves.toBeNull();
        expect(api.savePowerSchedule).toHaveBeenCalledWith(
          '2026-10-20T02:00:00Z',
          'America/Sao_Paulo',
          1,
        );
        await expect(store.cancelPowerSchedule()).resolves.toBeNull();
        expect(api.cancelPowerSchedule).toHaveBeenCalledWith(2);
        expect(store.powerSchedule()).toBeNull();
        expect(api.powerOff).not.toHaveBeenCalled();
      });

      const scheduled = {
        id: 'agendamento',
        dueAtUtc: '2026-10-20T01:00:00Z',
        timeZone: 'America/Sao_Paulo',
        status: 'pending',
        result: null,
        reason: null,
        version: 1,
      };
      const heldRead = () => {
        let answer!: (value: unknown) => void;
        api.powerSchedule.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
        return (value: unknown) => answer(value);
      };

      it('a schedule read that answers after a save does not hide the saved schedule', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        await started();
        const answer = heldRead();
        const reading = store.refreshPowerSchedule();
        api.savePowerSchedule.mockResolvedValue(scheduled);
        await store.savePowerSchedule(scheduled.dueAtUtc, scheduled.timeZone);
        answer({ active: null, last: null });
        await reading;
        expect(store.powerSchedule()).toEqual(scheduled);
      });

      it('a schedule read that answers after a cancel does not bring the schedule back', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerSchedule.mockResolvedValue({ active: scheduled, last: null });
        await started();
        const answer = heldRead();
        const reading = store.refreshPowerSchedule();
        await store.cancelPowerSchedule();
        answer({ active: scheduled, last: null });
        await reading;
        expect(store.powerSchedule()).toBeNull();
      });

      it('a schedule read that answers after a newer one is dropped', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        await started();
        const answer = heldRead();
        const older = store.refreshPowerSchedule();
        api.powerSchedule.mockResolvedValue({ active: scheduled, last: null });
        await store.refreshPowerSchedule();
        answer({ active: null, last: null });
        await older;
        expect(store.powerSchedule()).toEqual(scheduled);
      });

      it('a cancel refused because the schedule changed reads it again, so the next one is accepted', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerSchedule.mockResolvedValue({ active: scheduled, last: null });
        await started();
        const current = { ...scheduled, version: 3 };
        api.powerSchedule.mockResolvedValue({ active: current, last: null });
        api.cancelPowerSchedule.mockRejectedValueOnce(problem(409, 'power-schedule-changed'));
        const failure = await store.cancelPowerSchedule();
        expect(failure?.message).toBe('O agendamento mudou. Confira e tente de novo.');
        expect(store.powerSchedule()).toEqual(current);
        await expect(store.cancelPowerSchedule()).resolves.toBeNull();
        expect(api.cancelPowerSchedule).toHaveBeenLastCalledWith(3);
      });

      it('a save refused because the schedule changed shows the one that holds', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        await started();
        api.powerSchedule.mockResolvedValue({ active: scheduled, last: null });
        api.savePowerSchedule.mockRejectedValueOnce(problem(409, 'power-schedule-changed'));
        const failure = await store.savePowerSchedule('2026-10-20T02:00:00Z', 'America/Sao_Paulo');
        expect(failure?.kind).toBe('schedule-changed');
        expect(store.powerSchedule()).toEqual(scheduled);
      });

      it('asks for the safe power off, and says the TV is off once the agent confirmed it', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerOff.mockResolvedValueOnce('off');
        await started();
        expect(store.safePowerOff()).toBe(true);
        await expect(store.powerOff()).resolves.toBeNull();
        expect(api.powerOff).toHaveBeenCalledWith(true);
        expect(store.notice()?.text).toBe(
          'TV desligada. Se o app não a ligar, use o controle original.',
        );
      });

      it('tells the TV was already off instead of calling it an error', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerOff.mockResolvedValueOnce('already_off');
        await started();
        await expect(store.powerOff()).resolves.toBeNull();
        expect(store.notice()).toEqual({
          kind: 'info',
          text: 'A TV já estava desligada.',
        });
      });

      it('returns the agent reason to the sheet and never repeats the request', async () => {
        api.tvs.mockResolvedValue([safeTv]);
        api.powerOff.mockRejectedValueOnce(
          new HttpErrorResponse({
            status: 502,
            error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'uncertain' },
          }),
        );
        await started();
        const failure = await store.powerOff();
        expect(failure?.kind).toBe('command-failed');
        expect(failure?.message).toBe('Veja se a TV desligou.');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(api.powerOff).toHaveBeenCalledTimes(1);
      });

      it('an agent without the capability keeps the request of before', async () => {
        api.tvs.mockResolvedValue([{ ...safeTv, capabilities: ['tv.remote', 'tv.kind.android'] }]);
        await started();
        expect(store.safePowerOff()).toBe(false);
        await expect(store.powerOff()).resolves.toBeNull();
        expect(api.powerOff).toHaveBeenCalledWith(false);
        expect(store.notice()?.text).toContain('A TV deve desligar');
      });

      it('without the list of TVs it also keeps the request of before', async () => {
        api.tvs.mockRejectedValue(problem(404));
        await started();
        expect(store.safePowerOff()).toBe(false);
        await store.powerOff();
        expect(api.powerOff).toHaveBeenCalledWith(false);
      });
    });

    it('does not call the API when the buttons are disabled', async () => {
      await started();
      online.set(false);
      const failure = await store.powerOff();
      expect(failure?.message).toContain('Sem rede');
      expect(api.powerOff).not.toHaveBeenCalled();
    });
  });

  describe('text', () => {
    it('validates before calling the API, without a toast', async () => {
      await started();
      for (const text of ['a\nb', 'a'.repeat(201)]) {
        const failure = await store.sendText(text);
        expect(failure?.kind).toBe('invalid');
        expect(failure?.message).toContain('até 200 caracteres');
      }
      expect(api.sendText).not.toHaveBeenCalled();
      expect(store.notice()).toBeNull();
    });

    it('sends the empty text: it erases what the agent typed on the TV', async () => {
      await started();
      expect(isValidTvText('')).toBe(true);
      await expect(store.sendText('')).resolves.toBeNull();
      expect(api.sendText).toHaveBeenCalledWith('');
      expect(store.notice()).toBeNull();
    });

    it('sends valid text, counting characters (not UTF-16 units), and stays quiet', async () => {
      await started();
      expect(isValidTvText('😀'.repeat(200))).toBe(true);
      expect(isValidTvText('😀'.repeat(201))).toBe(false);
      await expect(store.sendText('batman')).resolves.toBeNull();
      expect(api.sendText).toHaveBeenCalledWith('batman');
      expect(store.notice()).toBeNull();
    });

    it('returns the failure without a toast and learns that the agent is off', async () => {
      await started();
      api.sendText.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      const timeout = await store.sendText('batman');
      expect(timeout?.kind).toBe('timeout');
      expect(store.notice()).toBeNull();

      api.sendText.mockRejectedValueOnce(problem(503, 'agent-offline'));
      expect((await store.sendText('batman'))?.kind).toBe('agent-offline');
      expect(store.state()?.agentOnline).toBe(false);
    });

    it('a text without an answer never raises the slow notice: the bar shows it', async () => {
      await started();
      api.sendText.mockReturnValueOnce(new Promise<never>(() => undefined));
      void store.sendText('batman');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(TestBed.inject(SlowCommandWatch).isSlow('tv')).toBe(false);
    });

    it('records one failure for each streak, and none for a text the TV only did not confirm', async () => {
      await started();
      const record = vi.spyOn(TestBed.inject(ClientTelemetry), 'record');
      const send = async (agentError: string | null) => {
        if (agentError) {
          api.sendText.mockRejectedValueOnce(
            new HttpErrorResponse({ status: 502, error: { status: 502, agentError } }),
          );
        }
        return (await store.sendText('batman'))?.code;
      };
      expect(await send('text_unconfirmed')).toBe('text_unconfirmed');
      expect(record).not.toHaveBeenCalled();
      expect(await send('text_field_closed')).toBe('text_field_closed');
      await send('text_field_closed');
      await send('text_field_closed');
      expect(record).toHaveBeenCalledTimes(1);
      await send(null);
      await send('text_field_closed');
      expect(record).toHaveBeenCalledTimes(2);
    });

    it('does not call the API while the remote cannot send', async () => {
      await started();
      online.set(false);
      const failure = await store.sendText('batman');
      expect(failure?.kind).toBe('agent-offline');
      expect(api.sendText).not.toHaveBeenCalled();
    });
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

  describe('screens of the TV settings', () => {
    const androidTv = (capabilities: string[]): TvSummary => ({
      id: 'sala',
      name: 'Sala',
      isDefault: true,
      agentSlug: null,
      kind: 'android',
      online: true,
      capabilities,
    });
    const withSettings = ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'];

    it('signals presence first, opens the screen and says so', async () => {
      api.tvs.mockResolvedValue([androidTv(withSettings)]);
      const order: string[] = [];
      api.presence.mockImplementation(async () => void order.push('presence'));
      api.openSettings.mockImplementation(async () => void order.push('open'));
      await started();
      await expect(store.openSettings('WIFI')).resolves.toBe(true);
      expect(order).toEqual(['presence', 'open']);
      expect(api.openSettings).toHaveBeenCalledWith('WIFI');
      expect(store.notice()?.text).toBe('Rede aberta na TV.');
      await expect(store.openSettings('SETTINGS')).resolves.toBe(true);
      expect(store.notice()?.text).toBe('Configurações abertas na TV.');
    });

    it('does nothing on its own: only the call opens a screen', async () => {
      api.tvs.mockResolvedValue([androidTv(withSettings)]);
      await started();
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(api.openSettings).not.toHaveBeenCalled();
    });

    it('does not ask a TV whose agent does not declare it, nor while the remote cannot send', async () => {
      api.tvs.mockResolvedValue([androidTv(['tv.remote', 'tv.kind.android', 'tv.adb'])]);
      await started();
      await expect(store.openSettings('WIFI')).resolves.toBe(false);
      expect(api.openSettings).not.toHaveBeenCalled();

      api.tvs.mockResolvedValue([androidTv(withSettings)]);
      await store.refreshTvs();
      online.set(false);
      await expect(store.openSettings('WIFI')).resolves.toBe(false);
      expect(api.openSettings).not.toHaveBeenCalled();
    });

    it('shows the failure as a notice and does not repeat the request', async () => {
      api.tvs.mockResolvedValue([androidTv(withSettings)]);
      await started();
      api.openSettings.mockRejectedValueOnce(problem(409, 'settings-unsupported'));
      await expect(store.openSettings('WIFI')).resolves.toBe(false);
      expect(help()?.help.message).toBe('Esta TV não abre essa tela pelo app.');
      // Esta TV não abre a tela: repetir o mesmo pedido não adiantaria.
      expect(help()?.canRetry).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.openSettings).toHaveBeenCalledTimes(1);
    });
  });

  describe('shortcuts', () => {
    it('launches an app in the control and names it by "Atalho n"', async () => {
      await started();
      await expect(store.launch(shortcut(2))).resolves.toBe(true);
      expect(api.launch).toHaveBeenCalledWith('s2');
      expect(store.notice()?.text).toBe('App aberto na TV.');
    });

    it('launches an installed app that is out of the control: pinning only decides the row of shortcuts', async () => {
      await started();
      await expect(store.launch(shortcut(2, { enabled: false, installed: true }))).resolves.toBe(
        true,
      );
      expect(api.launch).toHaveBeenCalledWith('s2');
    });

    it('does not launch an app that left the TV', async () => {
      await started();
      await expect(store.launch(shortcut(2, { enabled: false, installed: false }))).resolves.toBe(
        false,
      );
      expect(api.launch).not.toHaveBeenCalled();
    });

    it('does not launch while the remote cannot send, whatever the app', async () => {
      await started();
      online.set(false);
      await expect(store.launch(shortcut(2))).resolves.toBe(false);
      expect(api.launch).not.toHaveBeenCalled();
    });

    it('refreshes the list through the API and reads it again', async () => {
      await started();
      api.shortcuts.mockResolvedValue([shortcut(1), shortcut(2), shortcut(3)]);
      await expect(store.refreshShortcuts()).resolves.toBe(true);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(store.shortcuts()).toHaveLength(3);
      expect(store.notice()?.text).toBe('Lista de apps atualizada.');
    });

    it('a quiet refresh fails without a notice', async () => {
      await started();
      api.refreshShortcuts.mockRejectedValueOnce(problem(502, 'command-failed'));
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(false);
      expect(store.notice()).toBeNull();
    });

    it('asks the TV for its apps quietly at most once per interval, a tap on refresh always', async () => {
      await started();
      await store.refreshShortcuts({ quiet: true });
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(false);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      await store.refreshShortcuts();
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
      vi.setSystemTime(Date.now() + QUIET_SHORTCUTS_REFRESH_MS);
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(true);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(3);
    });

    it('renames and hides, replacing the item with what the API returned', async () => {
      await started();
      api.updateShortcut.mockResolvedValueOnce(shortcut(1, { customLabel: 'Sala' }));
      await expect(store.renameShortcut('s1', 'Sala')).resolves.toBe(true);
      expect(api.updateShortcut).toHaveBeenCalledWith('s1', { customLabel: 'Sala' });
      expect(store.shortcuts()?.[0].customLabel).toBe('Sala');

      api.updateShortcut.mockResolvedValueOnce(shortcut(2, { enabled: false }));
      await expect(store.setShortcutEnabled('s2', false)).resolves.toBe(true);
      expect(store.shortcuts()?.[1].enabled).toBe(false);
    });

    it('does not edit without network', async () => {
      await started();
      online.set(false);
      await expect(store.renameShortcut('s1', 'Sala')).resolves.toBe(false);
      expect(api.updateShortcut).not.toHaveBeenCalled();
      expect(help()?.help.title).toBe('Sem Internet');
    });

    it('offers "Tentar de Novo" on a failed edit even with the PC off, and the retry edits again', async () => {
      const down = { ...hot, agentOnline: false, connection: 'disconnected' };
      api.state.mockResolvedValue(down);
      await started();
      expect(store.canSend()).toBe(false);
      api.updateShortcut.mockRejectedValueOnce(problem(504));
      await expect(store.renameShortcut('s1', 'Sala')).resolves.toBe(false);
      expect(help()?.canRetry).toBe(true);

      api.updateShortcut.mockResolvedValueOnce(shortcut(1, { customLabel: 'Sala' }));
      TestBed.inject(FailureHelpService).retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.updateShortcut).toHaveBeenCalledTimes(2);
      expect(store.shortcuts()?.[0].customLabel).toBe('Sala');
    });
  });

  describe('missing ADB permission', () => {
    const unauthorized = () =>
      new HttpErrorResponse({
        status: 502,
        error: { type: PROBLEM + 'command-failed', status: 502, agentError: 'adb_unauthorized' },
      });
    let permission: TvAdbPermission;

    beforeEach(() => {
      permission = TestBed.inject(TvAdbPermission);
      permission.attach(); // a tela do controle hospeda a folha
    });

    afterEach(() => permission.detach());

    it('opens the permission sheet instead of only showing the error when a shortcut is refused', async () => {
      await started();
      api.launch.mockRejectedValueOnce(unauthorized());
      await expect(store.launch(shortcut(1))).resolves.toBe(false);
      expect(permission.sheetOpen()).toBe(true);
      expect(permission.needs()).toBe(true);
      expect(store.notice()).toBeNull(); // o erro não aparece em cima da folha
      expect(help()).toBeNull(); // nem a folha de ajuda
    });

    it('opens it for the other ADB actions too (cleanup), and after "Agora Não" a refused launch offers the retry', async () => {
      await started();
      api.cleanup.mockRejectedValueOnce(unauthorized());
      await store.cleanup();
      expect(permission.sheetOpen()).toBe(true);
      permission.dismiss();
      api.launch.mockRejectedValueOnce(unauthorized());
      await store.launch(shortcut(1));
      // Depois de "Agora Não": a folha de ajuda abre com o botão "Tentar de Novo"
      expect(permission.sheetOpen()).toBe(false);
      expect(help()).not.toBeNull();
      expect(help()?.help.message).toBe(
        'A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.',
      );
      expect(help()?.canRetry).toBe(true);

      // Usar o retry chama refreshShortcuts (barulhento), não launch de novo
      api.refreshShortcuts.mockResolvedValueOnce(undefined);
      api.shortcuts.mockResolvedValueOnce([shortcut(1)]);
      TestBed.inject(FailureHelpService).retry();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(api.launch).toHaveBeenCalledTimes(1); // só o launch original
    });

    it('keeps the plain error for failures that are not about the permission', async () => {
      await started();
      api.launch.mockRejectedValueOnce(problem(502, 'command-failed'));
      await store.launch(shortcut(1));
      expect(permission.sheetOpen()).toBe(false);
      expect(permission.needs()).toBe(false);
      expect(help()?.help.title).toBe('Não Deu Certo');
    });

    it('Atualizar lista is the request that shows the prompt: the notice shows once the agent says "pending", with no sheet', async () => {
      await started();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      api.state.mockResolvedValue({ ...hot, adbPermission: 'pending' });
      await expect(store.refreshShortcuts()).resolves.toBe(false);
      await flush();
      expect(permission.waiting()).toBe(true);
      expect(permission.sheetOpen()).toBe(false);
      expect(store.notice()).toBeNull();
    });

    it('a refused refresh that shows no prompt on the TV is told, not turned into a notice', async () => {
      await started();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      api.state.mockResolvedValue({
        ...hot,
        adbPermission: 'missing',
        adbPermissionReason: 'tv_refused',
      });
      await store.refreshShortcuts();
      await vi.advanceTimersByTimeAsync(3000);
      expect(permission.waiting()).toBe(false);
      expect(permission.phase()).toBe('noprompt');
      expect(permission.sheetOpen()).toBe(true);
    });

    it('with a panel blocking the screen, that same case becomes a short error instead', async () => {
      await started();
      const dialog = document.createElement('dialog');
      const lookup = vi
        .spyOn(document, 'querySelector')
        .mockImplementation((selector: string) => (selector.startsWith('dialog') ? dialog : null));
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      api.state.mockResolvedValue({
        ...hot,
        adbPermission: 'missing',
        adbPermissionReason: 'tv_refused',
      });
      await store.refreshShortcuts();
      await vi.advanceTimersByTimeAsync(3000);
      expect(help()?.help.message).toBe('A TV não mostrou o aviso. Tente de novo.');
      lookup.mockRestore();
    });

    it('another device at the address opens the "TV não encontrada" sheet instead of only an error', async () => {
      await started();
      api.launch.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 502,
          error: {
            type: PROBLEM + 'command-failed',
            status: 502,
            agentError: 'adb_device_changed',
          },
        }),
      );
      await store.launch(shortcut(1));
      expect(permission.sheetOpen()).toBe(true);
      expect(permission.phase()).toBe('notfound');
      expect(store.notice()).toBeNull();
    });

    it('with no screen to host the sheet, the help sheet shows with the retry button', async () => {
      permission.detach();
      await started();
      api.launch.mockRejectedValueOnce(unauthorized());
      await store.launch(shortcut(1));
      // Sem tela para hospedar a folha de permissão: a folha de ajuda abre com "Tentar de Novo"
      expect(help()).not.toBeNull();
      expect(help()?.help.message).toBe(
        'A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.',
      );
      expect(help()?.canRetry).toBe(true);
      // Limpa a folha para provar que a segunda falha a abre de novo
      TestBed.inject(FailureHelpService).close();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      await store.refreshShortcuts();
      expect(help()).not.toBeNull();
      expect(help()?.help.message).toBe(
        'A TV ainda não liberou o app. Toque em Tentar de Novo e aceite na TV.',
      );
      expect(help()?.canRetry).toBe(true);
      permission.attach();
    });

    it('an account with control but without tv:launch, refused with adb_unauthorized, gets the help sheet with canRetry false', async () => {
      const permService = TestBed.inject(TvPermissionService);
      const adbPermission = TestBed.inject(TvAdbPermission);
      adbPermission.detach();
      const waiting = [{ tvId: 'tv-a', name: 'Sala' }];
      permService.pending.set(waiting);
      permService.dismiss('tv-a');
      TestBed.inject(SessionState).setUser({
        id: ACCOUNT,
        email: 'guest@example.com',
        displayName: 'guest',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      TestBed.tick();
      const down = { ...hot, connection: 'disconnected', power: 'unknown' };
      api.tvs.mockResolvedValue([
        {
          id: 'tv-a',
          name: 'Sala',
          isDefault: true,
          agentSlug: 'sala',
          kind: 'samsung',
          online: true,
          capabilities: [],
        },
      ]);
      await started();
      emit('tv.state', down);
      api.sendKey.mockRejectedValueOnce(unauthorized());
      await store.sendKey('OK');
      expect(permService.current()).toBeNull();
      expect(help()?.help.message).toBe('A TV ainda não liberou o app.');
      expect(help()?.canRetry).toBe(false);
      adbPermission.attach();
    });

    it('a refresh that works clears the need', async () => {
      await started();
      permission.denied();
      await expect(store.refreshShortcuts()).resolves.toBe(true);
      expect(permission.needs()).toBe(false);
      expect(permission.sheetOpen()).toBe(false);
    });

    it('a quiet refresh (opening the apps) that is refused shows nothing and opens no sheet', async () => {
      await started();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(false);
      await flush();
      expect(store.notice()).toBeNull();
      expect(permission.sheetOpen()).toBe(false);
      expect(permission.waiting()).toBe(false);
    });

    it('a quiet refresh does not ask the TV again while the permission is missing', async () => {
      await started();
      permission.denied();
      permission.dismiss();
      await expect(store.refreshShortcuts({ quiet: true })).resolves.toBe(false);
      expect(api.refreshShortcuts).not.toHaveBeenCalled();
    });
  });

  describe('reordering the shortcuts', () => {
    const STATE_KEY = tvStateCacheKey(ACCOUNT);
    const ICONS_KEY = tvIconsCacheKey(ACCOUNT);
    const order = () => store.shortcuts()?.map((item) => item.id);
    /** A lista como o servidor a devolve depois de gravar a ordem: os mesmos atalhos, renumerados de 1 a n. */
    const confirmed = (...ids: string[]) =>
      ids.map((id, index) => shortcut(Number(id.slice(1)), { position: index + 1 }));
    const pending = () => {
      let settle!: (list: TvShortcut[]) => void;
      const promise = new Promise<TvShortcut[]>((resolve) => {
        settle = resolve;
      });
      return { promise, settle };
    };

    beforeEach(async () => {
      api.shortcuts.mockResolvedValue([shortcut(1), shortcut(2), shortcut(3)]);
      await started();
    });

    it('shows the new order at once, before the server answers, with the positions renumbered', async () => {
      const send = pending();
      api.reorderShortcuts.mockReturnValueOnce(send.promise);

      const done = store.reorder(['s3', 's1', 's2']);

      expect(order()).toEqual(['s3', 's1', 's2']);
      expect(store.shortcuts()?.map((item) => item.position)).toEqual([1, 2, 3]);
      expect(api.reorderShortcuts).toHaveBeenCalledWith(['s3', 's1', 's2']);
      send.settle(confirmed('s3', 's1', 's2'));
      await expect(done).resolves.toBe(true);
      expect(order()).toEqual(['s3', 's1', 's2']);
      expect(store.notice()).toBeNull();
    });

    it('keeps everything else about a shortcut (name, icon, whether it is in the control)', async () => {
      api.shortcuts.mockResolvedValue([
        shortcut(1, { customLabel: 'Sala', iconDataUri: 'data:image/png;base64,AAAA' }),
        shortcut(2, { enabled: false }),
      ]);
      await store.refresh();
      api.reorderShortcuts.mockReturnValueOnce(pending().promise);

      void store.reorder(['s2', 's1']);

      expect(store.shortcuts()?.[1]).toMatchObject({
        id: 's1',
        customLabel: 'Sala',
        iconDataUri: 'data:image/png;base64,AAAA',
      });
      expect(store.shortcuts()?.[0]).toMatchObject({ id: 's2', enabled: false });
    });

    it('goes back to the last order the server confirmed, says it was not saved, and reads the list again', async () => {
      api.reorderShortcuts.mockRejectedValueOnce(problem(400, 'validation-failed'));
      // A leitura de conferência não volta (ainda): a volta da ordem não pode depender dela.
      api.shortcuts.mockReturnValueOnce(new Promise(() => undefined));

      const done = store.reorder(['s3', 's1', 's2']);
      expect(order()).toEqual(['s3', 's1', 's2']);

      await expect(done).resolves.toBe(false);
      expect(order()).toEqual(['s1', 's2', 's3']);
      expect(store.shortcuts()?.map((item) => item.position)).toEqual([1, 2, 3]);
      expect(help()?.help.title).toBe('Não Deu Certo');
      expect(help()?.help.message).toBe(
        'Não foi possível salvar a nova ordem. Ela voltou ao que era.',
      );
      await flush();
      expect(api.shortcuts).toHaveBeenCalledTimes(2);
    });

    it('a failed reorder offers "Tentar de Novo", which sends the same order again', async () => {
      api.reorderShortcuts.mockRejectedValueOnce(problem(504));
      await expect(store.reorder(['s2', 's1', 's3'])).resolves.toBe(false);
      expect(help()?.canRetry).toBe(true);
      api.reorderShortcuts.mockResolvedValueOnce(confirmed('s2', 's1', 's3'));
      TestBed.inject(FailureHelpService).retry();
      await flush();
      expect(api.reorderShortcuts).toHaveBeenCalledTimes(2);
      expect(api.reorderShortcuts).toHaveBeenLastCalledWith(['s2', 's1', 's3']);
    });

    it('says the real cause when it is the network, the session or the limit', async () => {
      for (const [error, title, text] of [
        [problem(0), 'Sem Internet', 'Sem conexão com o servidor.'],
        [problem(401), 'Sessão Expirada', 'Sua sessão acabou. Entre de novo.'],
        [problem(429), 'Toques Demais', 'Toques demais. Espere um pouco.'],
      ] as const) {
        api.reorderShortcuts.mockRejectedValueOnce(error);
        await expect(store.reorder(['s2', 's1', 's3'])).resolves.toBe(false);
        expect(help()?.help.title).toBe(title);
        expect(help()?.help.message).toBe(text);
        expect(order()).toEqual(['s1', 's2', 's3']);
      }
    });

    it('joins the taps made while a send is going: the newest order goes out right after, and once', async () => {
      const first = pending();
      api.reorderShortcuts
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(confirmed('s3', 's2', 's1'));

      const a = store.reorder(['s2', 's1', 's3']);
      const b = store.reorder(['s2', 's3', 's1']);
      const c = store.reorder(['s3', 's2', 's1']);

      expect(api.reorderShortcuts).toHaveBeenCalledTimes(1);
      expect(order()).toEqual(['s3', 's2', 's1']);
      first.settle(confirmed('s2', 's1', 's3'));
      await expect(Promise.all([a, b, c])).resolves.toEqual([true, true, true]);

      expect(api.reorderShortcuts).toHaveBeenCalledTimes(2);
      expect(api.reorderShortcuts).toHaveBeenLastCalledWith(['s3', 's2', 's1']);
      expect(order()).toEqual(['s3', 's2', 's1']);
    });

    it('does not flash back to an older order while the newest is still on its way', async () => {
      const first = pending();
      const second = pending();
      api.reorderShortcuts.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

      const done = store.reorder(['s2', 's1', 's3']);
      void store.reorder(['s3', 's2', 's1']);
      first.settle(confirmed('s2', 's1', 's3'));
      await flush();

      // O primeiro envio voltou, o segundo ainda não: a tela fica no pedido mais novo.
      expect(order()).toEqual(['s3', 's2', 's1']);
      second.settle(confirmed('s3', 's2', 's1'));
      await done;
      expect(order()).toEqual(['s3', 's2', 's1']);
    });

    it('goes back to what the earlier send confirmed when a later one in the chain is refused', async () => {
      const first = pending();
      api.reorderShortcuts
        .mockReturnValueOnce(first.promise)
        .mockRejectedValueOnce(problem(400, 'validation-failed'));

      // A leitura que vem depois da recusa já traz o que o servidor guardou: a ordem do primeiro envio.
      api.shortcuts.mockResolvedValue(confirmed('s2', 's1', 's3'));

      const done = store.reorder(['s2', 's1', 's3']);
      void store.reorder(['s3', 's2', 's1']);
      first.settle(confirmed('s2', 's1', 's3'));

      await expect(done).resolves.toBe(false);
      expect(order()).toEqual(['s2', 's1', 's3']);
      await flush();
      expect(order()).toEqual(['s2', 's1', 's3']);
    });

    it('holds a list that arrives from the stream while sending, so it does not undo the new order', async () => {
      const send = pending();
      api.reorderShortcuts.mockReturnValueOnce(send.promise);
      api.shortcuts.mockResolvedValue(confirmed('s3', 's1', 's2'));

      const done = store.reorder(['s3', 's1', 's2']);
      emit('tv.shortcuts', [shortcut(1), shortcut(2), shortcut(3)]);

      expect(order()).toEqual(['s3', 's1', 's2']);
      send.settle(confirmed('s3', 's1', 's2'));
      await done;
      await flush();
      expect(order()).toEqual(['s3', 's1', 's2']);
      // O que chegou não era o que o servidor acabou de confirmar: a lista certa foi buscada de novo.
      expect(api.shortcuts).toHaveBeenCalledTimes(2);
    });

    it('needs no second read when the held list is exactly what the server confirmed (its own echo)', async () => {
      const send = pending();
      api.reorderShortcuts.mockReturnValueOnce(send.promise);

      const done = store.reorder(['s3', 's1', 's2']);
      emit('tv.shortcuts', confirmed('s3', 's1', 's2'));
      send.settle(confirmed('s3', 's1', 's2'));
      await done;
      await flush();

      expect(order()).toEqual(['s3', 's1', 's2']);
      expect(api.shortcuts).toHaveBeenCalledTimes(1);
    });

    it('applies a list from the stream as usual when nothing is being sent', () => {
      emit('tv.shortcuts', confirmed('s2', 's3', 's1'));
      expect(order()).toEqual(['s2', 's3', 's1']);
    });

    it('refuses a list that is not an exact permutation of the shortcuts it has, without calling the API', async () => {
      for (const ids of [['s1', 's2'], ['s1', 's1', 's2'], ['s1', 's2', 's9'], []]) {
        await expect(store.reorder(ids)).resolves.toBe(false);
      }
      expect(api.reorderShortcuts).not.toHaveBeenCalled();
      expect(order()).toEqual(['s1', 's2', 's3']);
    });

    it('does not reorder without network, and says why', async () => {
      online.set(false);

      await expect(store.reorder(['s3', 's1', 's2'])).resolves.toBe(false);

      expect(api.reorderShortcuts).not.toHaveBeenCalled();
      expect(order()).toEqual(['s1', 's2', 's3']);
      expect(help()?.help.title).toBe('Sem Internet');
    });

    it('does not need the agent: it works with the agent off', async () => {
      emit('tv.state', { ...hot, agentOnline: false, connection: 'disconnected' });
      api.reorderShortcuts.mockResolvedValueOnce(confirmed('s2', 's1', 's3'));

      await expect(store.reorder(['s2', 's1', 's3'])).resolves.toBe(true);
    });

    it('keeps the new order in the cache the offline view reads', async () => {
      api.reorderShortcuts.mockResolvedValueOnce(confirmed('s3', 's1', 's2'));

      await store.reorder(['s3', 's1', 's2']);

      const cached = JSON.parse(localStorage.getItem(STATE_KEY)!);
      expect(cached.shortcuts.map((item: TvShortcut) => item.id)).toEqual(['s3', 's1', 's2']);
    });

    it('does not rewrite the cached icons just because the order changed', async () => {
      const withIcons = (...ids: string[]) =>
        confirmed(...ids).map((item) => ({
          ...item,
          iconDataUri: item.id === 's3' ? null : `data:image/png;base64,${item.id}`,
        }));
      api.shortcuts.mockResolvedValue(withIcons('s1', 's2', 's3'));
      await store.refresh();
      const set = vi.spyOn(Storage.prototype, 'setItem');
      api.reorderShortcuts.mockResolvedValueOnce(withIcons('s3', 's2', 's1'));

      await store.reorder(['s3', 's2', 's1']);

      expect(set.mock.calls.filter(([key]) => key === ICONS_KEY)).toHaveLength(0);
      set.mockRestore();
    });
  });

  describe('permissions', () => {
    const grant = (...permissions: string[]) => {
      TestBed.inject(SessionState).setUser({
        id: '1',
        email: 'a@b.c',
        displayName: 'A',
        role: 'guest',
        permissions,
      });
      TestBed.tick();
    };
    const noCallsToTheServer = () => {
      for (const fn of Object.values(api)) expect(fn).not.toHaveBeenCalled();
    };

    afterEach(() => localStorage.clear());

    it('without module:tv it opens nothing: no stream, no state, no shortcuts, no wake', async () => {
      grant('module:training');
      await started();
      expect(open).not.toHaveBeenCalled();
      noCallsToTheServer();
      await vi.advanceTimersByTimeAsync(600_000);
      setVisibility('hidden');
      setVisibility('visible');
      window.dispatchEvent(new Event('online'));
      await flush();
      expect(open).not.toHaveBeenCalled();
      noCallsToTheServer();
    });

    it('with only module:tv it reads (stream, state, shortcuts) but never wakes, on any path', async () => {
      grant('module:tv');
      await started();
      expect(open).toHaveBeenCalledTimes(1);
      expect(api.state).toHaveBeenCalledTimes(1);
      expect(api.shortcuts).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(120_000);
      setVisibility('hidden');
      setVisibility('visible');
      window.dispatchEvent(new Event('online'));
      await flush();
      // O fluxo e a leitura periódica continuam; o "aquecer" e a presença, que a API recusaria, nunca saem.
      expect(api.state.mock.calls.length).toBeGreaterThan(1);
      expect(api.wake).not.toHaveBeenCalled();
      expect(api.presence).not.toHaveBeenCalled();
    });

    it('with tv:control it wakes on opening, on every round and when the page is visible again', async () => {
      grant('module:tv', 'tv:control');
      await started();
      expect(api.wake).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(api.wake).toHaveBeenCalledTimes(2);
      setVisibility('hidden');
      setVisibility('visible');
      await flush();
      expect(api.wake).toHaveBeenCalledTimes(3);
    });

    it('a guest with tv:control cannot power off, launch, refresh the list or edit the shortcuts', async () => {
      grant('module:tv', 'tv:control');
      await started();
      await expect(store.sendKey('MUTE')).resolves.toBe(true);
      await expect(store.sendText('oi')).resolves.toBeNull();
      await expect(store.cleanup()).resolves.toBe(true);

      const power = await store.powerOff();
      expect(power?.kind).toBe('forbidden');
      expect(power?.message).toBe('Você não pode fazer isso.');
      await expect(store.launch(shortcut(1))).resolves.toBe(false);
      await expect(store.refreshShortcuts()).resolves.toBe(false);
      await expect(store.renameShortcut('s1', 'Novo')).resolves.toBe(false);
      await expect(store.setShortcutEnabled('s1', false)).resolves.toBe(false);
      await expect(store.reorder(['s2', 's1'])).resolves.toBe(false);

      expect(api.powerOff).not.toHaveBeenCalled();
      expect(api.launch).not.toHaveBeenCalled();
      expect(api.refreshShortcuts).not.toHaveBeenCalled();
      expect(api.updateShortcut).not.toHaveBeenCalled();
      expect(api.reorderShortcuts).not.toHaveBeenCalled();
    });

    it('a guest with only the view sends no key, no text and no cleanup, and says nothing about it', async () => {
      grant('module:tv');
      await started();
      await expect(store.sendKey('MUTE')).resolves.toBe(false);
      expect((await store.sendText('oi'))?.kind).toBe('forbidden');
      await expect(store.cleanup()).resolves.toBe(false);
      expect(api.sendKey).not.toHaveBeenCalled();
      expect(api.sendText).not.toHaveBeenCalled();
      expect(api.cleanup).not.toHaveBeenCalled();
      // Recusar aqui é silencioso: nenhum aviso de erro por algo que a tela nem oferece.
      expect(store.notice()).toBeNull();
    });

    it('launch, refresh and edit each need their own permission', async () => {
      grant('module:tv', 'tv:launch', 'tv:edit-shortcuts');
      await started();
      await expect(store.launch(shortcut(1))).resolves.toBe(true);
      await expect(store.refreshShortcuts()).resolves.toBe(true);
      api.updateShortcut.mockResolvedValue(shortcut(1, { customLabel: 'Novo' }));
      await expect(store.renameShortcut('s1', 'Novo')).resolves.toBe(true);
      expect(api.launch).toHaveBeenCalledTimes(1);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(api.updateShortcut).toHaveBeenCalledTimes(1);
    });

    it('power needs tv:power and nothing else', async () => {
      grant('module:tv', 'tv:power');
      await started();
      await expect(store.powerOff()).resolves.toBeNull();
      expect(api.powerOff).toHaveBeenCalledTimes(1);
    });

    it('the owner does everything, with no list needed', async () => {
      TestBed.inject(SessionState).setUser({
        id: '1',
        email: 'a@b.c',
        displayName: 'A',
        role: 'owner',
      });
      TestBed.tick();
      await started();
      expect(api.wake).toHaveBeenCalledTimes(1);
      await expect(store.powerOff()).resolves.toBeNull();
    });

    it('follows the session: gaining the control wakes at once, losing the view closes the stream, getting it back reopens', async () => {
      grant('module:tv');
      await started();
      expect(api.wake).not.toHaveBeenCalled();

      grant('module:tv', 'tv:control');
      await flush();
      expect(api.wake).toHaveBeenCalledTimes(1);
      // Outra lista com o controle já ligado não aquece de novo.
      grant('module:tv', 'tv:control', 'tv:power');
      await flush();
      expect(api.wake).toHaveBeenCalledTimes(1);

      grant('module:training');
      await flush();
      expect(events.observed).toBe(false);
      const reads = api.state.mock.calls.length;
      await vi.advanceTimersByTimeAsync(600_000);
      setVisibility('hidden');
      setVisibility('visible');
      await flush();
      expect(api.state.mock.calls.length).toBe(reads);
      expect(api.wake).toHaveBeenCalledTimes(1);

      grant('module:tv', 'tv:control');
      await flush();
      expect(open).toHaveBeenCalledTimes(2);
      expect(events.observed).toBe(true);
      expect(api.wake).toHaveBeenCalledTimes(2);
    });
  });

  describe('several TVs', () => {
    const tvOf = (id: string, isDefault = false, extra: Partial<TvSummary> = {}): TvSummary => ({
      id,
      name: id,
      isDefault,
      agentSlug: null,
      kind: 'android',
      online: true,
      capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
      ...extra,
    });
    const CASA = tvOf('casa', true);
    const AMIGO = tvOf('amigo');
    const selection = () => TestBed.inject(TvSelection);
    /** Uma promessa que o teste resolve quando quiser (a resposta que demora). */
    const deferred = <T>() => {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((ok, fail) => {
        resolve = ok;
        reject = fail;
      });
      return { promise, resolve, reject };
    };

    afterEach(() => localStorage.clear());

    for (const [name, act, sent] of [
      ['a cleanup', () => store.cleanup(), api.cleanup],
      ['opening settings', () => store.openSettings('WIFI'), api.openSettings],
      ['an app launch', () => store.launch(shortcut(1)), api.launch],
    ] as const) {
      it(`${name} still waiting for presence is not sent after switching TV`, async () => {
        const capabilities = [...CASA.capabilities, 'tv.settings.open.v1'];
        api.tvs.mockResolvedValue([
          { ...CASA, capabilities },
          { ...AMIGO, capabilities },
        ]);
        await started();
        const presence = deferred<void>();
        api.presence.mockReturnValueOnce(presence.promise);
        const pending = act();
        await flush();
        store.selectTv('amigo');
        presence.resolve();
        await expect(pending).resolves.toBe(false);
        expect(sent).not.toHaveBeenCalled();
        expect(store.notice()).toBeNull();
        expect(help()).toBeNull();
      });
    }

    it.each([
      ['opening the settings', () => api.openSettings, () => store.openSettings('WIFI')],
      ['the cleaning', () => api.cleanup, () => store.cleanup()],
      ['refreshing the app list', () => api.refreshShortcuts, () => store.refreshShortcuts()],
    ])(
      'a late success of %s on the previous TV does not confirm the permission of this one',
      async (_name, call, run) => {
        const capabilities = [...(CASA.capabilities ?? []), 'tv.settings.open.v1'];
        api.tvs.mockResolvedValue([{ ...CASA, capabilities }, AMIGO]);
        await started();
        const held = deferred<never>();
        call().mockReturnValueOnce(held.promise);
        const pending = run();
        await vi.advanceTimersByTimeAsync(2_000);
        expect(call()).toHaveBeenCalledTimes(1);
        store.selectTv('amigo');
        const permission = TestBed.inject(TvAdbPermission);
        permission.denied();
        held.resolve(undefined as never);
        await pending;
        expect(permission.needs()).toBe(true);
      },
    );

    it('names the only TV in the stream once it is known, and a second opening does not reopen it', async () => {
      api.tvs.mockResolvedValue([CASA]);
      await started();
      expect(open.mock.calls.map(([path]) => path)).toEqual([
        '/api/v1/tv/events',
        '/api/v1/tv/events?tvId=casa',
      ]);
      expect(events.observed).toBe(true);
      expect(store.multiple()).toBe(false);
      // O que já se sabia fica: é a mesma TV.
      expect(store.state()?.volume).toBe(22);
      expect(store.shortcuts()).toHaveLength(2);
      await store.refreshTvs();
      expect(open).toHaveBeenCalledTimes(2);

      // Outra visita neste aparelho: o fluxo já abre com o id e não se refaz.
      store.stop();
      TestBed.resetTestingModule();
      configure();
      identify(ACCOUNT);
      store = TestBed.inject(TvStore);
      open.mockClear();
      await started();
      expect(open.mock.calls.map(([path]) => path)).toEqual(['/api/v1/tv/events?tvId=casa']);
    });

    it('stays on the TV on the screen when another one, the default, reaches the account', async () => {
      api.tvs.mockResolvedValue([AMIGO]);
      await started();
      const streams = open.mock.calls.length;
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await store.refreshTvs();
      expect(store.multiple()).toBe(true);
      expect(store.selectedTv()?.id).toBe('amigo');
      expect(selection().tvId()).toBe('amigo');
      expect(open).toHaveBeenCalledTimes(streams);
      expect(store.state()?.volume).toBe(22);
    });

    it('keeps the plain events path when the list of TVs cannot be read', async () => {
      api.tvs.mockRejectedValue(problem(404));
      await started();
      expect(store.tvs()).toBeNull();
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events');
      expect(store.state()?.volume).toBe(22);
    });

    it('adopts the first TV of the list, naming it in the stream without losing what is on the screen', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      expect(store.multiple()).toBe(true);
      expect(store.selectedTv()?.id).toBe('casa');
      expect(open.mock.calls.map(([path]) => path)).toEqual([
        '/api/v1/tv/events',
        '/api/v1/tv/events?tvId=casa',
      ]);
      expect(store.state()?.volume).toBe(22);
    });

    it('opens the stream already on the TV the person had chosen', async () => {
      selection().setTvs([CASA, AMIGO]);
      selection().select('amigo');
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events?tvId=amigo');
      expect(store.selectedTv()?.id).toBe('amigo');
    });

    it('switching erases what was known about the previous TV at once and reopens the stream on the new one', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      expect(store.shortcuts()).not.toBeNull();
      open.mockClear();
      const gate = deferred<TvShortcut[]>();
      api.shortcuts.mockReturnValueOnce(gate.promise);

      store.selectTv('amigo');
      // Nada da TV anterior aparece na nova enquanto ela não responde.
      expect(store.state()).toBeNull();
      expect(store.shortcuts()).toBeNull();
      expect(store.status()).toBe('loading');
      expect(store.selectedTv()?.id).toBe('amigo');
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events?tvId=amigo');

      gate.resolve([shortcut(7)]);
      await flush();
      expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s7']);
      expect(store.status()).toBe('hot');
    });

    it('does nothing when the chosen TV is the one already in use', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      open.mockClear();
      store.selectTv('casa');
      await flush();
      expect(open).not.toHaveBeenCalled();
      expect(store.state()).not.toBeNull();
    });

    it('never paints on the new TV what the previous one answers late', async () => {
      selection().setTvs([CASA, AMIGO]);
      const lateState = deferred<unknown>();
      const lateShortcuts = deferred<TvShortcut[]>();
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      api.state.mockReturnValueOnce(lateState.promise);
      api.shortcuts.mockReturnValueOnce(lateShortcuts.promise);
      await started();

      api.shortcuts.mockResolvedValue([shortcut(5)]);
      store.selectTv('amigo');
      await flush();
      expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s5']);

      lateState.resolve({ ...hot, volume: 99 });
      lateShortcuts.resolve([shortcut(9)]);
      await flush();
      expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s5']);
      expect(store.state()?.volume).toBe(22);
    });

    it('does not show on the new TV the error of a key sent to the previous one', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      const gate = deferred<void>();
      api.sendKey.mockReturnValueOnce(gate.promise);
      const sending = store.sendKey('HOME');
      store.selectTv('amigo');
      await flush();
      gate.reject(problem(500));
      await expect(sending).resolves.toBe(false);
      expect(store.notice()).toBeNull();
      expect(store.inFlightKeys()).toBe(0);
    });

    it.each([
      ['a power off', () => api.powerOff, () => store.powerOff()],
      ['a text', () => api.sendText, () => store.sendText('oi')],
      ['a cleanup', () => api.cleanup, () => store.cleanup()],
      ['opening the settings', () => api.openSettings, () => store.openSettings('WIFI')],
    ])(
      '%s that fails late on the previous TV says nothing about this one',
      async (_name, call, run) => {
        const capabilities = [...(CASA.capabilities ?? []), 'tv.text', 'tv.settings.open.v1'];
        api.tvs.mockResolvedValue([{ ...CASA, capabilities }, AMIGO]);
        await started();
        const held = deferred<never>();
        call().mockReturnValueOnce(held.promise);
        const pending = run();
        await flush();
        expect(call()).toHaveBeenCalledTimes(1);
        // Nothing read of the new TV yet: no newer state hides what a late failure would leave.
        api.state.mockReturnValue(new Promise(() => undefined));
        store.selectTv('amigo');
        await flush();
        held.reject(problem(503, 'agent-offline'));
        await pending;
        expect(store.status()).toBe('loading');
        expect(store.canSend()).toBe(true);
        expect(store.notice()).toBeNull();
        expect(help()).toBeNull();
      },
    );

    it('does not say on the new TV that the previous one was turned off', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      const held = deferred();
      api.powerOff.mockReturnValueOnce(held.promise);
      const pending = store.powerOff();
      store.selectTv('amigo');
      held.resolve('off');
      await expect(pending).resolves.toBeNull();
      expect(store.notice()).toBeNull();
    });

    it('drops the order being saved for the previous TV instead of painting it on the new one', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      const gate = deferred<TvShortcut[]>();
      api.reorderShortcuts.mockReturnValueOnce(gate.promise);
      const saving = store.reorder(['s2', 's1']);
      api.shortcuts.mockResolvedValue([shortcut(7)]);
      store.selectTv('amigo');
      await flush();

      gate.resolve([shortcut(2), shortcut(1)]);
      await expect(saving).resolves.toBe(false);
      await flush();
      expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s7']);
      expect(store.notice()).toBeNull();
    });

    it('stamps the last state it keeps with the TV it belongs to', async () => {
      selection().setTvs([CASA, AMIGO]);
      selection().select('amigo');
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      expect(JSON.parse(localStorage.getItem(tvStateCacheKey(ACCOUNT)) ?? 'null').tv).toBe('amigo');
    });

    it('shows offline only the last state of the TV in use, never the one of another', async () => {
      const cached = (tv: string | null) =>
        JSON.stringify({ tv, state: hot, seenAt: Date.now() - 60_000, shortcuts: [shortcut(1)] });
      online.set(false);
      selection().setTvs([CASA, AMIGO]);

      // A TV padrão, com o guardado de outra TV: nada vale.
      localStorage.setItem(tvStateCacheKey(ACCOUNT), cached('amigo'));
      store.start();
      await flush();
      expect(store.state()).toBeNull();
      expect(store.shortcuts()).toBeNull();
      store.stop();

      // A TV padrão com o guardado dela (ou de antes de haver várias, sem o campo): vale.
      localStorage.setItem(tvStateCacheKey(ACCOUNT), cached(null));
      store.start();
      await flush();
      expect(store.state()?.volume).toBe(22);
    });

    it('reads the list again when the agent comes back, because its capabilities arrive with its hello', async () => {
      api.tvs.mockResolvedValue([CASA, AMIGO]);
      await started();
      const reads = api.tvs.mock.calls.length;
      emit('tv.state', { ...hot, agentOnline: false });
      await flush();
      expect(api.tvs.mock.calls.length).toBe(reads);
      emit('tv.state', hot);
      await flush();
      expect(api.tvs.mock.calls.length).toBe(reads + 1);
    });

    it('does not offer cleanup or typing on a Samsung, and does not even send them', async () => {
      const samsung = tvOf('sam', true, {
        kind: 'samsung',
        capabilities: ['tv.remote', 'tv.kind.samsung'],
      });
      api.tvs.mockResolvedValue([samsung]);
      await started();
      await expect(store.cleanup()).resolves.toBe(false);
      expect(api.cleanup).not.toHaveBeenCalled();
      await expect(store.sendText('oi')).resolves.toMatchObject({ kind: 'forbidden' });
      expect(api.sendText).not.toHaveBeenCalled();
    });

    describe('when another account signs in on the same page', () => {
      const session = () => TestBed.inject(SessionState);
      const SALA = tvOf('sala', true);
      const QUARTO = tvOf('quarto');
      /** O `tvId` com que a API de verdade sairia em cada chamada: ela o lê do `TvSelection` na hora de sair. */
      let seen: { call: string; tvId: string | null }[];
      const record = <T>(call: 'state' | 'shortcuts' | 'wake', result: () => Promise<T>) =>
        api[call].mockImplementation(() => {
          seen.push({ call, tvId: selection().tvId() });
          return result();
        });

      beforeEach(() => {
        seen = [];
        // A primeira conta nasce antes do store, como uma página aberta já autenticada; a troca que o grupo exercita é A → B.
        TestBed.resetTestingModule();
        configure();
        identify('conta-a');
        store = TestBed.inject(TvStore);
      });

      it('shows nothing of the previous account and asks nothing about its TVs', async () => {
        identify('conta-a');
        api.tvs.mockResolvedValue([CASA, AMIGO]);
        await started();
        expect(store.multiple()).toBe(true);
        expect(store.state()?.volume).toBe(22);

        // A sai (a tela da TV se desfaz) e B entra na mesma página, sem recarregar; as respostas de B demoram.
        store.stop();
        session().clear();
        identify('conta-b');
        const list = deferred<TvSummary[]>();
        const state = deferred<unknown>();
        const shortcuts = deferred<TvShortcut[]>();
        api.tvs.mockReturnValue(list.promise);
        record('state', () => state.promise);
        record('shortcuts', () => shortcuts.promise);
        record('wake', async () => undefined);
        open.mockClear();
        store.start();
        await flush();

        expect(store.tvs()).toBeNull();
        expect(store.selectedTv()).toBeNull();
        expect(store.multiple()).toBe(false);
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        expect(store.status()).toBe('loading');
        // Nada vai à API nem ao fluxo antes de a lista da conta nova chegar.
        expect(seen).toEqual([]);
        expect(open).not.toHaveBeenCalled();

        list.resolve([SALA, QUARTO]);
        await flush();
        expect(store.tvs()?.map((tv) => tv.id)).toEqual(['sala', 'quarto']);
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events?tvId=sala');
        expect(seen.length).toBeGreaterThan(0);
        // Nenhuma chamada saiu com o `tvId` de A.
        expect(seen.every((call) => call.tvId === 'sala')).toBe(true);

        state.resolve({ ...hot, volume: 7 });
        shortcuts.resolve([shortcut(9)]);
        await flush();
        expect(store.state()?.volume).toBe(7);
        expect(store.shortcuts()?.map((item) => item.id)).toEqual(['s9']);
      });

      it('drops a list that the previous account asked for and that only arrives after the next one signed in', async () => {
        identify('conta-a');
        const late = deferred<TvSummary[]>();
        api.tvs.mockReturnValueOnce(late.promise);
        await started();

        // Nenhuma rodada de detecção de mudanças passou entre uma conta e outra: a guarda não pode depender de um efeito.
        identify('conta-b');
        late.resolve([CASA, AMIGO]);
        await flush();

        expect(store.tvs()).toBeNull();
        expect(selection().tvId()).toBeNull();
        expect(store.selectedTv()).toBeNull();
      });

      it('closes the stream of the previous account at once and reopens it only after the list of the new one', async () => {
        identify('conta-a');
        api.tvs.mockResolvedValue([CASA, AMIGO]);
        const lateState = deferred<unknown>();
        api.state.mockReturnValueOnce(lateState.promise);
        await started();
        emit('tv.state', { ...hot, volume: 31 });
        emit('tv.shortcuts', [shortcut(5)]);
        expect(events.observed).toBe(true);
        expect(store.state()?.volume).toBe(31);
        open.mockClear();
        api.sendKey.mockClear();

        // Outra aba entrou noutra conta e esta página renovou a sessão com ela, com a tela da TV aberta.
        const list = deferred<TvSummary[]>();
        api.tvs.mockReturnValue(list.promise);
        identify('conta-b');
        // Antes mesmo de o Angular processar o efeito da sessão, a ação não pode reutilizar a TV de A.
        await expect(store.sendKey('HOME')).resolves.toBe(false);
        expect(api.sendKey).not.toHaveBeenCalled();
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        TestBed.tick();
        await flush();
        expect(events.observed).toBe(false);
        expect(store.tvs()).toBeNull();
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        expect(open).not.toHaveBeenCalled();

        // O que A ainda tinha em voo chega tarde e não é pintado.
        lateState.resolve({ ...hot, volume: 99 });
        await flush();
        expect(store.state()).toBeNull();

        list.resolve([SALA]);
        await flush();
        expect(open).toHaveBeenCalledTimes(1);
        expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events?tvId=sala');
        expect(events.observed).toBe(true);
        expect(store.tvs()?.map((tv) => tv.id)).toEqual(['sala']);
        expect(store.state()?.volume).toBe(22);
      });

      it('stops the stream and shows nothing when the session ends with the screen still open', async () => {
        identify('conta-a');
        await started();
        expect(store.state()).not.toBeNull();

        session().clear();
        TestBed.tick();
        await flush();
        expect(events.observed).toBe(false);
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        const calls = api.state.mock.calls.length;
        await vi.advanceTimersByTimeAsync(600_000);
        expect(api.state.mock.calls.length).toBe(calls);
      });

      it('does not show the next account, offline, the last state the previous one left on this device', async () => {
        identify('conta-a');
        await started();
        expect(store.state()?.volume).toBe(22);
        expect(store.shortcuts()).toHaveLength(2);
        store.stop();

        // A página é recarregada (outro injetor; o armazenamento fica) e B entra sem rede.
        TestBed.resetTestingModule();
        configure();
        identify('conta-b');
        store = TestBed.inject(TvStore);
        online.set(false);
        await started();
        expect(store.state()).toBeNull();
        expect(store.shortcuts()).toBeNull();
        expect(store.status()).toBe('offline');
        store.stop();

        // O que A deixou continua à espera dela.
        TestBed.resetTestingModule();
        configure();
        identify('conta-a');
        store = TestBed.inject(TvStore);
        await started();
        expect(store.state()?.volume).toBe(22);
        expect(store.shortcuts()).toHaveLength(2);
      });

      it.each([
        ['without network', false],
        ['with network', true],
      ])(
        'drops the caches kept before there were accounts, %s, and gives them to no one',
        async (_, network) => {
          localStorage.setItem(
            'uniover.tv.last-state',
            JSON.stringify({ state: hot, seenAt: Date.now(), shortcuts: [shortcut(1)] }),
          );
          localStorage.setItem(
            'uniover.tv.app-icons',
            JSON.stringify({ s1: 'data:image/png;base64,AAAA' }),
          );
          online.set(network);
          api.state.mockRejectedValue(problem(500));
          api.shortcuts.mockRejectedValue(problem(500));
          await started();

          expect(store.state()).toBeNull();
          expect(store.shortcuts()).toBeNull();
          expect(localStorage.getItem('uniover.tv.last-state')).toBeNull();
          expect(localStorage.getItem('uniover.tv.app-icons')).toBeNull();
          expect(localStorage.getItem(tvStateCacheKey(ACCOUNT))).toBeNull();
          expect(localStorage.getItem(tvIconsCacheKey(ACCOUNT))).toBeNull();
        },
      );

      it('keeps the app icons of each account under a key of its own, even when the lists are the same', async () => {
        const icon = 'data:image/png;base64,AAAA';
        identify('conta-a');
        await started();
        emit('tv.shortcuts', [shortcut(1, { iconDataUri: icon })]);
        expect(JSON.parse(localStorage.getItem(tvIconsCacheKey('conta-a')) ?? '{}')).toEqual({
          s1: icon,
        });
        store.stop();

        identify('conta-b');
        // Depois da troca, B só abre o fluxo quando a lista dela chega; sem isso este evento não teria assinante.
        api.tvs.mockResolvedValue([SALA]);
        await started();
        emit('tv.shortcuts', [shortcut(1, { iconDataUri: icon })]);
        expect(JSON.parse(localStorage.getItem(tvIconsCacheKey('conta-b')) ?? '{}')).toEqual({
          s1: icon,
        });
        expect(localStorage.getItem(tvStateCacheKey('conta-b'))).not.toBeNull();
      });
    });
  });

  describe('green first and last: only a confirmed failure changes the state', () => {
    /** Uma promessa que o teste resolve quando quiser (a resposta que demora). */
    const deferred = <T>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((ok) => {
        resolve = ok;
      });
      return { promise, resolve };
    };
    const offlineSince = '2026-10-28T22:24:00Z';
    const pcOff = {
      ...hot,
      agentOnline: false,
      connection: 'disconnected',
      volume: null,
      offlineSince,
    };

    it('before any reading the state is "loading" (green) and the remote is usable', async () => {
      const gate = deferred<unknown>();
      api.state.mockReturnValue(gate.promise);
      await started();
      expect(store.state()).toBeNull();
      expect(store.status()).toBe('loading');
      expect(store.canSend()).toBe(true);
      expect(store.disabledReason()).toBeNull();
      expect(store.pcOff()).toBe(false);
    });

    it('is "PC Desligado" only when the API says the agent is out AND since when', async () => {
      await started();
      emit('tv.state', pcOff);
      expect(store.status()).toBe('pc-off');
      expect(store.pcOff()).toBe(true);
      expect(store.canSend()).toBe(false);
      expect(store.agentOffText()).toMatch(/^PC Desligado desde \d{2}\/\d{2} \d{2}:\d{2}$/);
    });

    it('an agent out without the "since" keeps the behavior of before (agent off, no seal)', async () => {
      await started();
      emit('tv.state', { ...pcOff, offlineSince: undefined });
      expect(store.status()).toBe('agent-off');
      expect(store.pcOff()).toBe(false);
      expect(store.disabledReason()).toContain('computador que controla a TV está desligado');
    });

    it('an agent that is online never shows the seal, even with a stale "since"', async () => {
      await started();
      emit('tv.state', { ...hot, offlineSince });
      expect(store.status()).toBe('hot');
      expect(store.pcOff()).toBe(false);
    });

    it('the PC going off and coming back follows the state events', async () => {
      await started();
      emit('tv.state', pcOff);
      expect(store.pcOff()).toBe(true);
      emit('tv.state', hot);
      expect(store.pcOff()).toBe(false);
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
    });

    it('no network wins over the seal: with no connection nobody knows if the PC is off', async () => {
      await started();
      emit('tv.state', pcOff);
      online.set(false);
      expect(store.status()).toBe('offline');
      expect(store.pcOff()).toBe(false);
    });

    it('a 503 "reconnecting" is not a failure: stays green, the buttons stay on, and no seal shows', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(
        new HttpErrorResponse({
          status: 503,
          error: { type: PROBLEM + 'agent-offline', status: 503, reconnecting: true },
        }),
      );
      await expect(store.sendKey('OK')).resolves.toBe(false);
      expect(help()?.help.message).toBe('O PC está reconectando.');
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
      expect(store.pcOff()).toBe(false);
    });

    it('a 503 "agent off" with no state yet is a confirmed failure, with no waiting for the deadline', async () => {
      api.state.mockRejectedValue(problem(503, 'agent-offline'));
      await started();
      expect(store.status()).toBe('agent-off');
      expect(store.canSend()).toBe(false);
    });

    it.each(['agent-offline', 'agent-not-configured'])(
      'a read asked before a confirmed "%s" does not undo it, even with no state yet',
      async (type) => {
        const gate = deferred<unknown>();
        api.state.mockReturnValue(gate.promise);
        api.wake.mockRejectedValueOnce(problem(503, type));
        await started();
        gate.resolve(hot);
        await flush();
        expect(store.state()).toBeNull();
        expect(store.status()).toBe(type === 'agent-offline' ? 'agent-off' : 'unconfigured');
        expect(store.notConfigured()).toBe(type === 'agent-not-configured');
        expect(store.canSend()).toBe(false);
        // A falha respondeu à espera: nem esqueleto, nem erro de prazo depois.
        await vi.advanceTimersByTimeAsync(1_000);
        expect(store.stateLoading()).toBe(false);
      },
    );

    it('a failure that is not confirmed does not make an earlier read stale', async () => {
      const gate = deferred<unknown>();
      api.state.mockReturnValue(gate.promise);
      api.wake.mockRejectedValueOnce(problem(500, 'internal'));
      await started();
      gate.resolve(hot);
      await flush();
      expect(store.state()?.volume).toBe(hot.volume);
      expect(store.status()).toBe('hot');
    });

    it('a state read that fails with something that is not confirmed stays green until the deadline', async () => {
      api.state.mockRejectedValue(problem(500, 'internal'));
      await started();
      expect(store.status()).toBe('loading');
      expect(store.canSend()).toBe(true);
    });

    it('returning from the background reconnects at once and keeps the known state green meanwhile', async () => {
      await started();
      const gate = deferred<unknown>();
      api.state.mockReturnValue(gate.promise);
      setVisibility('hidden');
      api.state.mockClear();
      api.wake.mockClear();
      setVisibility('visible');
      await flush();
      expect(api.state).toHaveBeenCalledTimes(1);
      expect(api.wake).toHaveBeenCalledTimes(1);
      expect(store.status()).toBe('hot');
      expect(store.canSend()).toBe(true);
      gate.resolve({ ...hot, volume: 40 });
      await flush();
      expect(store.state()?.volume).toBe(40);
    });

    it('a page restored from the browser cache reads the state again, like coming back from the background', async () => {
      await started();
      api.state.mockClear();
      const restored = new Event('pageshow');
      Object.defineProperty(restored, 'persisted', { value: true });
      window.dispatchEvent(restored);
      await flush();
      expect(api.state).toHaveBeenCalledTimes(1);
      api.state.mockClear();
      const ordinary = new Event('pageshow');
      Object.defineProperty(ordinary, 'persisted', { value: false });
      window.dispatchEvent(ordinary);
      await flush();
      expect(api.state).not.toHaveBeenCalled();
    });

    it('a return announced by both "visible" and a restored page reads the state and wakes once', async () => {
      await started();
      setVisibility('hidden');
      api.state.mockClear();
      api.wake.mockClear();
      setVisibility('visible');
      const restored = new Event('pageshow');
      Object.defineProperty(restored, 'persisted', { value: true });
      window.dispatchEvent(restored);
      await flush();
      expect(api.state).toHaveBeenCalledTimes(1);
      expect(api.wake).toHaveBeenCalledTimes(1);
    });

    it('reads the power schedule with the rest, so the button of the header can show it', async () => {
      await started();
      expect(api.powerSchedule).toHaveBeenCalled();
    });

    describe('shimmer and its deadline', () => {
      it('shows no skeleton for a fast read, and only after the short wait for a slow one', async () => {
        const gate = deferred<unknown>();
        api.state.mockReturnValue(gate.promise);
        const shortcuts = deferred<TvShortcut[]>();
        api.shortcuts.mockReturnValue(shortcuts.promise);
        await started();
        expect(store.stateLoading()).toBe(false);
        expect(store.shortcutsLoading()).toBe(false);
        await vi.advanceTimersByTimeAsync(199);
        expect(store.stateLoading()).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        expect(store.stateLoading()).toBe(true);
        expect(store.shortcutsLoading()).toBe(true);
        expect(store.loading()).toBe(true);
        // Chegou o estado: só o esqueleto dele sai.
        gate.resolve(hot);
        await flush();
        expect(store.stateLoading()).toBe(false);
        expect(store.shortcutsLoading()).toBe(true);
        shortcuts.resolve([shortcut(1)]);
        await flush();
        expect(store.loading()).toBe(false);
      });

      it('never shimmers in a loop: past the deadline the skeleton goes and the failure shows', async () => {
        api.state.mockReturnValue(new Promise(() => undefined));
        api.shortcuts.mockReturnValue(new Promise(() => undefined));
        await started();
        await vi.advanceTimersByTimeAsync(7_000);
        expect(store.stateLoading()).toBe(true);
        expect(store.status()).toBe('loading');
        await vi.advanceTimersByTimeAsync(1_000);
        expect(store.stateLoading()).toBe(false);
        expect(store.shortcutsLoading()).toBe(false);
        expect(store.shortcutsFailed()).toBe(true);
        expect(store.status()).toBe('unresponsive');
        // Sem estado o motivo oferece tentar de novo, mas os botões seguem ativos.
        expect(store.canSend()).toBe(true);
        expect(store.disabledReason()).toBe('O controle não recebeu resposta. Tente de novo.');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(store.stateLoading()).toBe(false);
      });

      it('"Tentar de Novo" starts a new wait and clears the failure when the answer comes', async () => {
        api.state.mockReturnValue(new Promise(() => undefined));
        api.shortcuts.mockReturnValue(new Promise(() => undefined));
        await started();
        await vi.advanceTimersByTimeAsync(8_000);
        expect(store.status()).toBe('unresponsive');
        api.state.mockResolvedValue(hot);
        api.shortcuts.mockResolvedValue([shortcut(1)]);
        void store.refresh();
        await flush();
        expect(store.status()).toBe('hot');
        expect(store.shortcutsFailed()).toBe(false);
        expect(store.shortcuts()).toHaveLength(1);
      });

      it('does not count the deadline while the server is waking up (a cold start alone is not a failure)', async () => {
        serverState.set('waking');
        api.state.mockReturnValue(new Promise(() => undefined));
        await started();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(store.status()).toBe('loading');
        serverState.set('ok');
        await vi.advanceTimersByTimeAsync(8_000);
        expect(store.status()).toBe('unresponsive');
      });

      it('forgets the state of an old visit: waits for the read and then says there is no answer', async () => {
        await started();
        expect(store.status()).toBe('hot');
        store.stop();
        await vi.advanceTimersByTimeAsync(61_000);
        api.state.mockReturnValue(new Promise(() => undefined));
        await started();
        expect(store.state()).toBeNull();
        expect(store.status()).toBe('loading');
        await vi.advanceTimersByTimeAsync(8_000);
        expect(store.status()).toBe('unresponsive');
      });

      it('forgets that the PC was off in an old visit', async () => {
        await started();
        api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
        await store.sendKey('MUTE');
        expect(store.status()).toBe('agent-off');
        store.stop();
        await vi.advanceTimersByTimeAsync(61_000);
        api.state.mockReturnValue(new Promise(() => undefined));
        await started();
        expect(store.status()).toBe('loading');
      });

      it('keeps the state on a return within the time it is fresh', async () => {
        await started();
        store.stop();
        await vi.advanceTimersByTimeAsync(60_000);
        api.state.mockReturnValue(new Promise(() => undefined));
        await started();
        expect(store.status()).toBe('hot');
        await vi.advanceTimersByTimeAsync(8_000);
        expect(store.status()).toBe('hot');
      });

      it('has no skeleton when the state is already known: a later read only renews it', async () => {
        await started();
        api.state.mockReturnValue(new Promise(() => undefined));
        void store.refresh();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(store.stateLoading()).toBe(false);
        expect(store.status()).toBe('hot');
      });

      it('applies the state and the shortcuts as they come, even with the TV list still pending', async () => {
        const list = deferred<TvSummary[]>();
        api.tvs.mockReturnValue(list.promise);
        await started();
        expect(store.state()?.volume).toBe(22);
        expect(store.shortcuts()).toHaveLength(2);
        expect(store.stateLoading()).toBe(false);
      });
    });
  });
  describe('failure help sheet', () => {
    const service = () => TestBed.inject(FailureHelpService);

    it('"Tentar de Novo" sends the failed key again', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      service().retry();
      await flush();
      expect(api.sendKey).toHaveBeenCalledTimes(2);
      expect(api.sendKey).toHaveBeenLastCalledWith('OK');
    });

    it('does not offer "Tentar de Novo" when the PC is offline (the send is blocked)', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(503, 'agent-offline'));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('PC Desligado');
      expect(help()?.canRetry).toBe(false);
    });

    it('does not offer "Tentar de Novo" for the limit, which the server just refused', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(429));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('Toques Demais');
      expect(help()?.canRetry).toBe(false);
    });

    it('a stale shortcut says to refresh the list instead of "try again"', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(409, 'shortcut-disabled'));
      await store.sendKey('OK');
      expect(help()?.help.title).toBe('Lista Desatualizada');
      expect(help()?.help.fix).toBe('Atualize a lista de atalhos.');
    });

    it('a retry after the connection dropped says why instead of doing nothing', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(help()?.canRetry).toBe(true);
      online.set(false);
      service().retry();
      await flush();
      expect(api.sendKey).toHaveBeenCalledTimes(1);
      expect(help()?.help.title).toBe('Sem Internet');
    });

    it.each([
      ['session', problem(401)],
      ['forbidden', problem(403)],
      ['unsupported', problem(409, 'settings-unsupported')],
      ['shortcut-disabled', problem(409, 'shortcut-disabled')],
    ])(
      'does not offer "Tentar de Novo" for %s, where repeating cannot work',
      async (_name, error) => {
        await started();
        api.sendKey.mockRejectedValueOnce(error);
        await store.sendKey('OK');
        expect(help()).not.toBeNull();
        expect(help()?.canRetry).toBe(false);
      },
    );

    it('the sheet of a failure does not survive leaving the remote', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(help()).not.toBeNull();
      store.stop();
      expect(help()).toBeNull();
    });

    it('the sheet of a failure does not survive the account changing', async () => {
      await started();
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      expect(help()).not.toBeNull();
      identify('outra');
      await store.sendKey('OK').catch(() => undefined);
      expect(help()).toBeNull();
    });

    it('a retry that outlives the remote does nothing', async () => {
      await started();
      const open = vi.spyOn(service(), 'open');
      api.sendKey.mockRejectedValueOnce(problem(504, 'agent-timeout'));
      await store.sendKey('OK');
      const retry = open.mock.calls[0][0].retry;
      store.stop();
      retry?.();
      await flush();
      expect(api.sendKey).toHaveBeenCalledTimes(1);
    });

    it('a key that fails after leaving the remote opens no sheet over the next screen', async () => {
      await started();
      let fail: (reason: unknown) => void = () => undefined;
      api.sendKey.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      const pending = store.sendKey('OK');
      store.stop();
      fail(problem(504, 'agent-timeout'));
      await pending;
      expect(help()).toBeNull();
    });

    it('a cleanup that settles after leaving the remote opens no sheet', async () => {
      await started();
      let fail: (reason: unknown) => void = () => undefined;
      api.cleanup.mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject;
        }),
      );
      const pending = store.cleanup();
      store.stop();
      fail(problem(504, 'agent-timeout'));
      await pending;
      expect(help()).toBeNull();
    });

    it('a cleanup with failed steps is not reported as "TV limpa."', async () => {
      await started();
      api.cleanup.mockResolvedValueOnce({
        ok: true,
        latencyMs: 9000,
        closedApps: 0,
        freedMb: null,
        memoryBeforeMb: null,
        memoryAfterMb: null,
        failedSteps: ['go-home'],
      });
      await expect(store.cleanup()).resolves.toBe(true);
      expect(store.notice()).toBeNull();
      expect(help()?.help.message).toBe(
        'A limpeza terminou, mas algumas etapas não deram certo. Confira a TV.',
      );
      expect(help()?.canRetry).toBe(true);
    });

    it('an action blocked for lack of internet says "Sem Internet"', async () => {
      await started();
      online.set(false);
      const id = store.shortcuts()![0].id;
      await store.renameShortcut(id, 'Novo nome');
      expect(help()?.help.title).toBe('Sem Internet');
    });
  });
});
