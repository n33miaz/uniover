import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvApi } from './tv-api';
import { TvStore, isValidTvText } from './tv-store';
import { TvShortcut, TvSummary } from './tv-types';

const PROBLEM = 'https://uniover.app/problems/';

const problem = (status: number, kind = '', headers: Record<string, string> = {}) =>
  new HttpErrorResponse({
    status,
    headers: new HttpHeaders(headers),
    error: { type: kind ? PROBLEM + kind : undefined, status },
  });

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

describe('TvStore text and TV settings screens', () => {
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
});
