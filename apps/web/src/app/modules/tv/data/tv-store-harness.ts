// O que os arquivos de teste do TvStore dividem: a API falsa, o fluxo, a conta e o relógio.
import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { type Mock, vi } from 'vitest';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvApi } from './tv-api';
import { TvStore } from './tv-store';
import { TvShortcut } from './tv-types';

export const PROBLEM = 'https://uniover.app/problems/';

export const problem = (status: number, kind = '', headers: Record<string, string> = {}) =>
  new HttpErrorResponse({
    status,
    headers: new HttpHeaders(headers),
    error: { type: kind ? PROBLEM + kind : undefined, status },
  });

export const hot = {
  power: 'on',
  volume: 22,
  app: null,
  connection: 'hot',
  agentOnline: true,
  updatedAt: '2026-10-19T14:02:00Z',
};

export const shortcut = (position: number, overrides: Partial<TvShortcut> = {}): TvShortcut => ({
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

export const online = signal(true);
export const serverState = signal<ServerState>('ok');
export let events: Subject<StreamEvent>;
export let open: Mock;
export const api = {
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
/** A folha de ajuda que a falha abriu: o aviso passageiro de erro deixou de existir. */
export const help = () => TestBed.inject(FailureHelpService).view();

export const setVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
};
export const emit = (type: string, data: unknown = '') =>
  events.next({
    type,
    data: typeof data === 'string' ? data : JSON.stringify(data),
    lastEventId: '',
  });
export const flush = () => vi.advanceTimersByTimeAsync(0);
/** A conta de quase todos os testes; os de troca de conta usam outras. */
export const ACCOUNT = '1';
export const identify = (id: string) =>
  TestBed.inject(SessionState).setUser({
    id,
    email: `${id}@example.com`,
    displayName: id,
    role: 'owner',
  });
export const configure = () =>
  TestBed.configureTestingModule({
    providers: [
      { provide: TvApi, useValue: api },
      { provide: StreamService, useValue: { open } },
      { provide: ConnectivityService, useValue: { online, serverState, quiet: () => false } },
    ],
  });

/** Para o `beforeEach`: relógio e armazenamento limpos, respostas padrão e um store da conta de teste. */
export const createTvStore = (): TvStore => {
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
  return TestBed.inject(TvStore);
};

/** Para o `afterEach`. */
export const disposeTvStore = (store: TvStore) => {
  store.stop();
  vi.useRealTimers();
  // A conta identificada deixa dicas no armazenamento, que os outros arquivos de teste dividem.
  localStorage.clear();
};
