import {
  HttpErrorResponse,
  type HttpRequest,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NEVER, Subject, of, throwError } from 'rxjs';
import {
  phoneTvEndsStorageKey,
  phoneTvsStorageKey,
} from '../../modules/tv/data/transport/phone-tvs';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { PcAvailability } from '../modules/pc-availability';
import { SessionState } from '../session/session-state';
import { StreamService } from '../sse/stream.service';
import { LiveHomeStatus } from './live-home-status';
import { QUIET_DROP_MS } from './quiet-drop';

type Reply = object | number | null;

/** The home as the account sees it, against a server that answers by path (`null`: never answers). */
describe('LiveHomeStatus: PCs and TVs of the account', () => {
  const serverState = signal<'ok' | 'waking'>('ok');
  let server: Record<string, Reply>;
  let asked: string[];
  let tell: ((event: { id: string; reachable: boolean }) => void) | undefined;
  let live: LiveHomeStatus;
  let stop: (() => void) | undefined;

  const reply = (request: HttpRequest<unknown>) => {
    const path = request.url.replace('/api/v1', '');
    asked.push(path);
    const body = server[path] ?? null;
    if (body === null) return NEVER;
    return typeof body === 'number'
      ? throwError(() => new HttpErrorResponse({ status: body, url: request.url }))
      : of(new HttpResponse({ status: 200, body }));
  };
  const pcs = (...online: boolean[]) => ({
    available: online.length > 0,
    online: online[0] ?? false,
    pcs: online.map((on, i) => ({ agentId: `pc-${i}`, name: `PC ${i}`, online: on })),
  });
  const tvs = (...online: boolean[]) => ({
    items: online.map((on, i) => ({ id: `tv-${i}`, name: `TV ${i}`, online: on })),
  });
  const settled = async () => {
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
  };
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  };
  /** The home opens: it follows the status and reads the PCs for their card. */
  const open = async (permissions?: string[]) => {
    const session = TestBed.inject(SessionState);
    session.setToken('token-de-teste', 600);
    session.setUser({
      id: 'conta',
      email: 'a@b.c',
      displayName: 'Dono',
      role: permissions ? 'guest' : 'owner',
      permissions,
    });
    stop = live.watch();
    if (!permissions || permissions.includes('module:pc'))
      void TestBed.inject(PcAvailability).refresh();
    TestBed.tick();
    await settled();
  };
  const phone = (links: Record<string, string | null>, connected: string[] = []) => {
    localStorage.setItem(phoneTvsStorageKey('conta'), JSON.stringify(links));
    const UniOverTv = {
      info: () => Promise.reject(new Error('the home does not need it')),
      list: () =>
        Promise.resolve({
          tvs: Object.keys(links).map((id) => ({ id, reachable: connected.includes(id) })),
        }),
      wake: vi.fn(),
      addListener: (_: string, listener: typeof tell) => (tell = listener),
    };
    Object.assign(window, { Capacitor: { Plugins: { UniOverTv } } });
    return UniOverTv;
  };

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    localStorage.clear();
    serverState.set('ok');
    asked = [];
    // The default TV is behind a PC that is off, which is all the old reading told.
    server = {
      '/tv/state': { agentOnline: false, agentLinked: true },
      '/tv/tvs': tvs(false),
      '/pc/status': pcs(false),
    };
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([reply])),
        { provide: StreamService, useValue: { open: () => new Subject() } },
        { provide: ConnectivityService, useValue: { online: signal(true), serverState } },
      ],
    });
    live = TestBed.inject(LiveHomeStatus);
  });

  afterEach(() => {
    stop?.();
    TestBed.tick();
    delete (window as { Capacitor?: unknown }).Capacitor;
    localStorage.clear();
    vi.useRealTimers();
  });

  it('is on with the default TV behind a PC that is off and another PC online', async () => {
    server['/pc/status'] = pcs(false, true);
    await open();
    expect(live.status()).toMatchObject({
      agent: 'online',
      pcs: { online: 1, total: 2 },
      tvs: { online: 0, total: 1 },
    });
  });

  it('is on with only a TV that this phone reaches, and opens no connection for it', async () => {
    server['/tv/tvs'] = tvs();
    server['/pc/status'] = pcs();
    const plugin = phone({ n1: null }, ['n1']);
    await open();
    expect(live.status()).toMatchObject({ agent: 'online', tvs: { online: 1, total: 1 } });
    tell?.({ id: 'n1', reachable: false });
    TestBed.tick();
    expect(live.status()).toMatchObject({ agent: 'unknown', agentLinked: true });
    tell?.({ id: 'n1', reachable: true });
    TestBed.tick();
    expect(live.status().agent).toBe('online');
    expect(plugin.wake).not.toHaveBeenCalled();
  });

  it('a shared TV of the phone stops counting when its time ends', async () => {
    localStorage.setItem(phoneTvEndsStorageKey('conta'), JSON.stringify({ 'tv-0': Date.now() }));
    phone({ n1: 'tv-0' }, ['n1']);
    await open();
    expect(live.status().agent).toBe('offline');
  });

  it('a shared TV stops counting when its time ends with the home open and the API down', async () => {
    const lasts = QUIET_DROP_MS + 60_000;
    localStorage.setItem(
      phoneTvEndsStorageKey('conta'),
      JSON.stringify({ 'tv-0': Date.now() + lasts }),
    );
    phone({ n1: 'tv-0' }, ['n1']);
    server['/tv/tvs'] = 503;
    server['/pc/status'] = 503;
    await open();
    await advance(QUIET_DROP_MS + 9_000);
    expect(live.status()).toMatchObject({ agent: 'online', serviceDown: true });
    await advance(lasts - QUIET_DROP_MS - 9_000);
    expect(live.status()).toMatchObject({ agent: 'unknown', serviceDown: true });
  });

  it('is off when nothing of the account answers', async () => {
    await open();
    expect(live.status()).toMatchObject({ agent: 'offline', serviceDown: false });
  });

  it('is not known while one of the readings is missing, even with "off" remembered', async () => {
    localStorage.setItem('uniover.home.agent.v2.conta', 'offline');
    server['/pc/status'] = null;
    await open();
    expect(live.status()).toMatchObject({ agent: 'unknown', agentLinked: null });
  });

  it('has nothing linked without PCs and TVs, whatever PC is nearby', async () => {
    server['/tv/tvs'] = tvs();
    server['/pc/status'] = { available: false, online: false, nearby: [{ name: 'Vizinho' }] };
    await open();
    expect(live.status().agentLinked).toBe(false);
  });

  it('says that the service is down after the quiet time, and forgets the PCs of before', async () => {
    server['/pc/status'] = pcs(true);
    await open();
    server['/tv/tvs'] = 503;
    server['/pc/status'] = 503;
    await advance(31_000);
    expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
    await advance(QUIET_DROP_MS + 8_000);
    expect(live.status()).toMatchObject({ agent: 'unknown', serviceDown: true });
    server['/tv/tvs'] = tvs(false);
    server['/pc/status'] = pcs(true);
    await advance(8_000);
    expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
  });

  it('reads the PCs once on opening, then with the TVs, and never the state of one TV', async () => {
    await open();
    const count = (path: string) => asked.filter((item) => item === path).length;
    expect([count('/pc/status'), count('/tv/tvs')]).toEqual([1, 1]);
    server['/pc/status'] = pcs(true);
    await advance(30_000);
    expect([count('/pc/status'), count('/tv/tvs'), count('/tv/state')]).toEqual([2, 2, 0]);
    expect(live.status().agent).toBe('online');
  });

  it('a guest with only the PC never asks for TVs, and learns of the service from the app', async () => {
    server['/pc/status'] = pcs(true);
    await open(['module:pc']);
    expect(live.status()).toMatchObject({ agent: 'online', tvs: { online: 0, total: 0 } });
    expect(asked).toEqual(['/pc/status']);
    server['/pc/status'] = 0;
    serverState.set('waking');
    TestBed.tick();
    await advance(QUIET_DROP_MS + 9_000);
    expect(live.status()).toMatchObject({ agent: 'unknown', serviceDown: true });
    serverState.set('ok');
    server['/pc/status'] = pcs(true);
    await advance(9_000);
    expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
  });

  it('a guest with only the TV is told nothing about PCs', async () => {
    server['/pc/status'] = pcs(true);
    await open(['module:tv']);
    expect(asked).not.toContain('/pc/status');
    expect(live.status()).toMatchObject({ agent: 'offline', pcs: { online: 0, total: 0 } });
  });
});
