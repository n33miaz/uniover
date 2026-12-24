import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { makeShortcut, makeTv } from '../tv-test-kit';
import {
  type FakeTvPlugin,
  REACHABLE,
  createFakeTvPlugin,
  nativeError,
} from './transport/fake-tv-plugin';
import { PhoneTvs, phoneTvsStorageKey } from './transport/phone-tvs';
import { TvApi, phoneState } from './tv-api';
import { TvSelection } from './tv-selection';
import { TvStore } from './tv-store';
import type { TvState } from './tv-types';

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

  it('goes back to what the PC says when the phone loses the TV', async () => {
    await start('casa');
    plugin.state('n1', { reachable: false });
    expect(store.status()).toBe('pc-off');
    expect(store.canSend()).toBe(false);
  });

  it('does not call the wake and the presence of the PC while the phone carries the TV', async () => {
    await start('casa', AGENT_HOT);
    expect(plugin.wake).toHaveBeenCalledWith({ id: 'n1', power: false });
    document.dispatchEvent(new Event('pointerdown'));
    await store.wake();
    await settle();
    expect(api.wake).not.toHaveBeenCalled();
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
      expect(store.status()).toBe('tv-unreachable');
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

  it('asks to pair the TV of the account again only when the PC is not there for it', async () => {
    plugin.wake.mockRejectedValue(nativeError('not_paired'));
    await start('casa');
    expect(store.status()).toBe('not-paired');
    events.next({ type: 'tv.state', data: JSON.stringify(AGENT_HOT), lastEventId: '' });
    expect(store.status()).toBe('hot');
  });
});
