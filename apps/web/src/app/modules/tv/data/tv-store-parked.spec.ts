import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamService } from '../../../core/sse/stream.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { makeTv } from '../tv-test-kit';
import {
  type FakeTvPlugin,
  REACHABLE,
  createFakeTvPlugin,
  nativeError,
} from './transport/fake-tv-plugin';
import { phoneTvsStorageKey } from './transport/phone-tvs';
import { TvApi, phoneState } from './tv-api';
import { TvStore } from './tv-store';
import type { TvSummary } from './tv-types';

const SILENT =
  'A TV não ligou. Ligue-a uma vez pelo controle dela e confira se ela está no mesmo Wi-Fi.';
const EXPECT_MS = 30_000;

const problem = (status: number, kind: string, agentError?: string) =>
  new HttpErrorResponse({
    status,
    error: { type: `https://uniover.app/problems/${kind}`, status, agentError },
  });

describe('TvStore with a TV whose PC is on another one', () => {
  const online = signal(true);
  const serverState = signal<ServerState>('ok');
  const api = {
    tvs: vi.fn(),
    state: vi.fn(),
    shortcuts: vi.fn(),
    wake: vi.fn(),
    powerOn: vi.fn(),
    presence: vi.fn(),
    latestCleanup: vi.fn(),
    powerSchedule: vi.fn(),
  };
  let plugin: FakeTvPlugin | null;
  let store: TvStore;

  const pass = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
  };
  const advice = () => TestBed.inject(FailureHelpService).view()?.help.message ?? null;
  const start = async (more: Partial<TvSummary> = {}) => {
    api.tvs.mockResolvedValue([
      makeTv('sala', {
        isDefault: true,
        kind: 'samsung',
        appOnly: true,
        away: true,
        agentSlug: null,
        online: false,
        capabilities: [],
        ...more,
      }),
      makeTv('quarto'),
    ]);
    store = TestBed.inject(TvStore);
    store.start();
    await pass();
  };
  /** The phone paired the TV too. */
  const withPhone = () => {
    plugin = createFakeTvPlugin();
    plugin.has('n1');
    plugin.install();
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: 'sala' }));
    return plugin;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    online.set(true);
    serverState.set('ok');
    plugin = null;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    for (const fn of Object.values(api)) fn.mockReset().mockResolvedValue(undefined);
    api.state.mockImplementation(async () => phoneState(null, null));
    api.shortcuts.mockResolvedValue([]);
    api.latestCleanup.mockResolvedValue(null);
    api.powerSchedule.mockResolvedValue({ active: null, last: null });
    api.powerOn.mockResolvedValue('waking');
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: StreamService, useValue: { open: () => new Subject() } },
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
    plugin?.remove();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('offers to turn it on, and turns on nothing by itself', async () => {
    await start();
    expect(store.status()).toBe('app-only');
    expect(store.turnsOn()).toBe(true);
    // The list was not there yet when the page opened.
    api.wake.mockClear();
    await store.wake(false);
    expect(api.powerOn).not.toHaveBeenCalled();
    expect(api.wake).not.toHaveBeenCalled();
  });

  it('offers nothing for a TV that never had a PC, nor without the network', async () => {
    await start({ away: false });
    expect(store.turnsOn()).toBe(false);
    await store.wake();
    expect(api.powerOn).not.toHaveBeenCalled();
  });

  it('offers nothing without the network', async () => {
    await start();
    online.set(false);
    expect(store.turnsOn()).toBe(false);
  });

  it('asks a Samsung once more when the time ends, and says that it is on', async () => {
    await start();
    void store.wake();
    await pass();
    expect(store.expectedPower()).toBe('on');
    api.powerOn.mockResolvedValue('already_on');
    await pass(EXPECT_MS);
    expect(api.powerOn).toHaveBeenCalledTimes(2);
    expect(store.expectedPower()).toBeNull();
    expect(store.notice()).toMatchObject({ kind: 'info', text: 'TV ligada' });
    expect(advice()).toBeNull();
  });

  it('says what to do when it did not turn on, and takes another tap', async () => {
    await start();
    void store.wake();
    await pass(EXPECT_MS);
    expect(api.powerOn).toHaveBeenCalledTimes(2);
    expect(advice()).toBe(SILENT);
    expect(store.expectedPower()).toBeNull();
    void store.wake();
    await pass();
    expect(api.powerOn).toHaveBeenCalledTimes(3);
    expect(store.expectedPower()).toBe('on');
  });

  it.each(['android', 'roku'] as const)(
    'claims nothing of a %s, which nobody reads',
    async (kind) => {
      await start({ kind });
      void store.wake();
      await pass(EXPECT_MS);
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      expect(advice()).toContain('Se a TV não ligou, ligue-a uma vez pelo controle dela');
    },
  );

  it('claims nothing when the PC does not answer the second time', async () => {
    await start();
    void store.wake();
    await pass();
    api.powerOn.mockRejectedValue(problem(504, 'agent-timeout'));
    await pass(EXPECT_MS);
    expect(advice()).toContain('Se a TV não ligou');
  });

  it('says at once that it was already on', async () => {
    api.powerOn.mockResolvedValue('already_on');
    await start();
    void store.wake();
    await pass();
    expect(store.expectedPower()).toBeNull();
    expect(store.notice()?.text).toBe('TV ligada');
    await pass(EXPECT_MS);
    expect(api.powerOn).toHaveBeenCalledTimes(1);
  });

  it.each([
    [problem(422, 'tv-app-only'), 'Atualize o UniOver no PC'],
    [problem(503, 'agent-offline'), 'O PC está desligado ou sem internet.'],
    [problem(502, 'command-failed', 'tv_unreachable'), 'A TV não respondeu.'],
  ])('stops waiting and says why the PC could not: %#', async (error, text) => {
    api.powerOn.mockRejectedValue(error);
    await start();
    void store.wake();
    await pass();
    expect(store.expectedPower()).toBeNull();
    expect(advice()).toContain(text);
    expect(store.turnsOn()).toBe(true);
  });

  it('forgets the wait when the person goes to another TV', async () => {
    await start();
    void store.wake();
    await pass();
    store.selectTv('quarto');
    await pass(EXPECT_MS);
    expect(api.powerOn).toHaveBeenCalledTimes(1);
    expect(advice()).toBeNull();
  });

  it('leaves it to the phone that turned it on', async () => {
    const phone = withPhone();
    phone.wake.mockRejectedValue(nativeError('unreachable'));
    await start();
    phone.wake.mockResolvedValue({ ...REACHABLE, turnOn: 'on' });
    void store.wake();
    await pass();
    expect(phone.wake).toHaveBeenLastCalledWith({ id: 'n1', power: true });
    expect(api.powerOn).not.toHaveBeenCalled();
  });

  it.each(['unreachable', 'no_network'])(
    'asks the PC after a phone that could not: %s',
    async (code) => {
      const phone = withPhone();
      phone.wake.mockRejectedValue(nativeError(code));
      await start();
      phone.wake.mockClear();
      void store.wake();
      await pass();
      expect(phone.wake).toHaveBeenCalledWith({ id: 'n1', power: true });
      expect(api.powerOn).toHaveBeenCalledTimes(1);
      expect(phone.wake.mock.invocationCallOrder[0]).toBeLessThan(
        api.powerOn.mock.invocationCallOrder[0],
      );
    },
  );
});
