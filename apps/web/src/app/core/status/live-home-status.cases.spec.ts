import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Subject } from 'rxjs';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { ResumeGrace } from '../connectivity/resume-grace';
import { PcAvailability } from '../modules/pc-availability';
import { SessionState } from '../session/session-state';
import { StreamEvent, StreamService } from '../sse/stream.service';
import { HOME_STATUS_CONFIG, HomeStatusConfig, LiveHomeStatus } from './live-home-status';
import { QUIET_DROP_MS } from './quiet-drop';

const TVS = '/api/v1/tv/tvs';
const TVS_READ = `${TVS}?followsJoined=true`;

/** The list with one TV, whose PC is on or off; without a value the TV does not say. */
const tvs = (online?: boolean) => ({ items: [{ id: 'tv-1', name: 'Sala', online }] });
/** These cases are about the TVs: the account was already read and has no PC. */
const NO_PC = {
  status: signal({ available: false, online: false }),
  lastRead: signal(1),
  readsStarted: () => 0,
  refresh: () => Promise.resolve(true),
};

describe('LiveHomeStatus', () => {
  const online = signal(true);
  const config: { -readonly [K in keyof HomeStatusConfig]: HomeStatusConfig[K] } = {
    pollMs: 30_000,
    watchdogTtlMs: 30 * 60_000,
  };
  let events: Subject<StreamEvent>;
  let open: ReturnType<typeof vi.fn>;
  let http: HttpTestingController;
  let session: SessionState;
  let live: LiveHomeStatus;
  let stops: (() => void)[];

  const signIn = (
    role: string | undefined = 'owner',
    { id = '1', permissions }: { id?: string; permissions?: string[] } = {},
  ) => {
    session.setToken('token-de-teste', 600);
    session.setUser({ id, email: 'a@b.c', displayName: 'Neemias', role, permissions });
  };
  /** A tela aparece: começa o acompanhamento e deixa os efeitos rodarem. */
  const watch = () => {
    const stop = live.watch();
    stops.push(stop);
    TestBed.tick();
    return stop;
  };
  const answer = (body: object = tvs(true)) => http.expectOne(TVS_READ).flush(body);
  const emit = (type: string, data: unknown) =>
    events.next({
      type,
      data: typeof data === 'string' ? data : JSON.stringify(data),
      lastEventId: '',
    });
  const advance = (ms: number) => {
    vi.advanceTimersByTime(ms);
    TestBed.tick();
  };

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    vi.setSystemTime(new Date(2026, 9, 20, 10, 0));
    localStorage.clear();
    online.set(true);
    config.pollMs = 30_000;
    config.watchdogTtlMs = 30 * 60_000;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    events = new Subject<StreamEvent>();
    open = vi.fn(() => events.asObservable());
    stops = [];
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: HOME_STATUS_CONFIG, useValue: config },
        { provide: StreamService, useValue: { open } },
        { provide: ConnectivityService, useValue: { online } },
        { provide: PcAvailability, useValue: NO_PC },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    session = TestBed.inject(SessionState);
    live = TestBed.inject(LiveHomeStatus);
  });

  afterEach(() => {
    for (const stop of stops) stop();
    TestBed.tick();
    localStorage.clear();
    vi.useRealTimers();
  });

  describe('service down', () => {
    /** The API does not answer for longer than the quiet time of a drop. */
    const outage = (fail: () => void) => {
      for (let passed = 0; passed <= QUIET_DROP_MS + 8_000; passed += 1_000) {
        fail();
        advance(1_000);
      }
    };
    const cut = () =>
      http
        .match(TVS_READ)
        .forEach((request) => request.error(new ProgressEvent('error'), { status: 0 }));

    beforeEach(() => {
      signIn();
      watch();
      answer(tvs(true));
    });

    it('is reported only when the API did not answer, and clears when it does', () => {
      advance(30_000);
      outage(cut);
      expect(live.status()).toMatchObject({ agent: 'unknown', serviceDown: true });
      cut();
      advance(8_000);
      answer(tvs(true));
      expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
    });

    it('is not reported for a call that failed right after coming back to the app: the last state stays', () => {
      advance(29_000);
      TestBed.inject(ResumeGrace).begin();
      advance(1_000);
      http.expectOne(TVS_READ).error(new ProgressEvent('error'), { status: 0 });
      expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
    });

    it('is reported again for a failure after the grace period', () => {
      TestBed.inject(ResumeGrace).begin();
      advance(4_100);
      advance(30_000);
      outage(cut);
      expect(live.status()).toMatchObject({ agent: 'unknown', serviceDown: true });
    });

    it.each([502, 503, 504])('is reported for the %i of the proxy', (status) => {
      advance(30_000);
      outage(() =>
        http
          .match(TVS_READ)
          .forEach((request) => request.flush('', { status, statusText: 'Gateway' })),
      );
      expect(live.status().serviceDown).toBe(true);
    });

    it.each([429, 500])('is not reported for a %i, and the last state stays', (status) => {
      advance(30_000);
      http.expectOne(TVS_READ).flush('', { status, statusText: 'Resposta' });
      expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
    });

    it('drops the agent state and its remembered value on a 401', () => {
      expect(localStorage.getItem('uniover.home.agent.v2.1')).toBe('online');
      advance(30_000);
      http.expectOne(TVS_READ).flush('', { status: 401, statusText: 'Resposta' });
      expect(live.status()).toMatchObject({ agent: 'unknown', serviceDown: false });
      expect(localStorage.getItem('uniover.home.agent.v2.1')).toBeNull();
    });

    it.each([403, 404])(
      'is not reported for a %i: the account sees no TV, so it has no agent and no dot',
      (status) => {
        advance(30_000);
        http.expectOne(TVS_READ).flush('', { status, statusText: 'Resposta' });
        expect(live.status()).toMatchObject({
          agent: 'unknown',
          agentLinked: false,
          serviceDown: false,
        });
        expect(localStorage.getItem('uniover.home.agent.v2.1')).toBe('none');
      },
    );

    it('clears on any stream event too', () => {
      advance(30_000);
      outage(cut);
      expect(live.status().serviceDown).toBe(true);
      http.match(TVS_READ);
      TestBed.tick();
      emit('tv.state', { agentOnline: true });
      expect(live.status().serviceDown).toBe(false);
      advance(8_000);
      http.match(TVS_READ).forEach((request) => !request.cancelled && request.flush(tvs(true)));
      expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
    });
  });
});
