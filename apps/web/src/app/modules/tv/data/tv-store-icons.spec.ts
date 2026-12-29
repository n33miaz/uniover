import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { TvApi } from './tv-api';
import {
  ICONS_CACHE_MAX_CHARS,
  TvStore,
  tvIconsCacheKey,
  tvIconsStamp,
  tvStateCacheKey,
} from './tv-store';
import { TvShortcut } from './tv-types';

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
});
