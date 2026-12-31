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
const NO_TVS = { items: [] };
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

  const setVisibility = (state: 'visible' | 'hidden') => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    TestBed.tick();
  };
  const signIn = (
    role: string | undefined = 'owner',
    { id = '1', permissions }: { id?: string; permissions?: string[] } = {},
  ) => {
    session.setToken('token-de-teste', 600);
    session.setUser({ id, email: 'a@b.c', displayName: 'Neemias', role, permissions });
  };
  const ALERTS = '/api/v1/devices/agent-alerts';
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
  const watchdog = (kind: string, severity: string) =>
    emit('tv.watchdog', { kind, severity, detail: '', attempts: 1, at: '2026-10-20T10:00:00Z' });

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

  describe('without permission to ask', () => {
    it('makes no call and opens no stream without a session', () => {
      watch();
      advance(120_000);
      http.expectNone(TVS_READ);
      expect(open).not.toHaveBeenCalled();
      expect(live.status().agent).toBe('unknown');
    });

    it('waits while the session is still being confirmed', () => {
      signIn();
      session.clear('unknown');
      session.setPending();
      watch();
      http.expectNone(TVS_READ);
      expect(open).not.toHaveBeenCalled();
    });

    it('still tells the name of the last account while the session is not confirmed', () => {
      signIn();
      const name = session.user()?.displayName;
      TestBed.resetTestingModule();
      const opened = TestBed.inject(SessionState);
      opened.setPending();
      expect(opened.user()).toBeNull();
      expect(TestBed.inject(LiveHomeStatus).status().userName).toBe(name);
    });

    it.each([
      ['none', false],
      ['online', null],
    ])(
      'with "%s" remembered for the last account, a pending session says linked = %s and no state',
      (remembered, linked) => {
        localStorage.setItem('uniover.home.agent.v2.1', remembered);
        localStorage.setItem('uniover.account-id', '1');
        TestBed.resetTestingModule();
        TestBed.inject(SessionState).setPending();
        expect(TestBed.inject(LiveHomeStatus).status()).toMatchObject({
          agent: 'unknown',
          agentLinked: linked,
        });
      },
    );

    it('never calls for a guest without the TV', () => {
      signIn('guest', { permissions: ['module:training'] });
      watch();
      advance(120_000);
      http.expectNone(TVS_READ);
      expect(open).not.toHaveBeenCalled();
    });

    it('never calls for a guest whose permission list is not known', () => {
      signIn('guest');
      watch();
      advance(120_000);
      http.expectNone(TVS_READ);
      expect(open).not.toHaveBeenCalled();
    });

    it('never calls while the role is unknown', () => {
      session.setToken('token-de-teste', 600);
      watch();
      http.expectNone(TVS_READ);
      expect(open).not.toHaveBeenCalled();
    });

    it('starts as soon as the session turns into the owner one', () => {
      watch();
      http.expectNone(TVS_READ);
      signIn();
      TestBed.tick();
      answer(tvs(false));
      expect(live.status().agent).toBe('offline');
    });

    it('does not call before anyone is watching', () => {
      signIn();
      TestBed.tick();
      http.expectNone(TVS_READ);
      expect(open).not.toHaveBeenCalled();
    });
  });

  describe('agent', () => {
    beforeEach(() => signIn());

    it('says that this app follows a joined TV, so its read does not restart the wait', () => {
      watch();
      const request = http.expectOne((r) => r.url === TVS);
      expect(request.request.params.get('followsJoined')).toBe('true');
      request.flush(tvs(true));
    });

    it('reads the state on entering and says the agent is on', () => {
      watch();
      expect(live.status().agent).toBe('unknown');
      answer(tvs(true));
      expect(live.status()).toEqual({
        userName: 'Neemias',
        agent: 'online',
        watcher: 'unknown',
        serviceDown: false,
        agentLinked: true,
        pcs: { online: 0, total: 0 },
        tvs: { online: 1, total: 1 },
      });
    });

    it('reutiliza o último estado salvo antes da primeira leitura em segundo plano', () => {
      localStorage.setItem('uniover.home.agent.v2.1', 'online');
      const cached = TestBed.runInInjectionContext(() => new LiveHomeStatus());
      expect(cached.status().agent).toBe('online');
      expect(cached.loading()).toBe(false);
    });

    it('só mostra espera depois do atraso, e a resposta troca pelo estado sem apagar a tela', () => {
      watch();
      expect(live.loading()).toBe(false);
      advance(399);
      expect(live.loading()).toBe(false);
      advance(1);
      expect(live.loading()).toBe(true);
      answer(tvs(true));
      expect(live.loading()).toBe(false);
      expect(live.status().agent).toBe('online');
    });

    it('para a espera sozinha se a leitura nunca volta (o brilho não fica em laço)', () => {
      watch();
      advance(400);
      expect(live.loading()).toBe(true);
      advance(7_599);
      expect(live.loading()).toBe(true);
      advance(1);
      expect(live.loading()).toBe(false);
    });

    it('guarda o último estado por conta, sob a chave dela', () => {
      watch();
      answer(tvs(true));
      expect(localStorage.getItem('uniover.home.agent.v2.1')).toBe('online');
      expect(localStorage.getItem('uniover.home.agent.v1')).toBeNull();
    });

    it('says the agent is off', () => {
      watch();
      answer(tvs(false));
      expect(live.status().agent).toBe('offline');
    });

    it('says "no data" when the body does not tell', () => {
      watch();
      answer(tvs());
      expect(live.status().agent).toBe('unknown');
    });

    it('opens the stream on the plain events path, for the state, the watchdog and the cuts only', () => {
      watch();
      answer();
      expect(open).toHaveBeenCalledTimes(1);
      const [path, types] = open.mock.calls[0];
      expect(path).toBe('/api/v1/tv/events');
      expect(path).not.toMatch(/token|\?/);
      expect(types).toEqual(['tv.state', 'tv.watchdog', 'error']);
    });

    it('follows the agent in real time from the stream', () => {
      watch();
      answer(tvs(true));
      emit('tv.state', { agentOnline: true });
      http.expectNone(TVS_READ);
      emit('tv.state', { agentOnline: false, connection: 'disconnected' });
      answer(tvs(false));
      expect(live.status().agent).toBe('offline');
      emit('tv.state', { agentOnline: false, volume: 3 });
      http.expectNone(TVS_READ);
      emit('tv.state', { agentOnline: true, connection: 'hot' });
      answer(tvs(true));
      expect(live.status().agent).toBe('online');
    });

    it('ignores stream events it cannot read', () => {
      watch();
      answer(tvs(true));
      emit('tv.state', 'não é json');
      emit('tv.state', { power: 'on' });
      emit('tv.watchdog', { kind: 'repair_failed' });
      emit('tv.watchdog', 'não é json');
      expect(live.status().agent).toBe('online');
    });

    it('takes the name from the session', () => {
      expect(live.status().userName).toBe('Neemias');
      session.clear('anonymous');
      expect(live.status().userName).toBeNull();
    });
  });

  describe('watcher', () => {
    beforeEach(() => {
      signIn();
      watch();
      answer(tvs(true));
    });

    it('stays "no data" without evidence', () => {
      expect(live.status().watcher).toBe('unknown');
    });

    it('turns into an alert on an error or a failed repair', () => {
      watchdog('repair_failed', 'error');
      expect(live.status().watcher).toBe('alert');
    });

    it('treats the error severity as an alert whatever the kind', () => {
      watchdog('adb_unreachable', 'error');
      expect(live.status().watcher).toBe('alert');
    });

    it('treats a failed repair as an alert even with a lower severity', () => {
      watchdog('repair_failed', 'warn');
      expect(live.status().watcher).toBe('alert');
    });

    it('is "in order" after a repair or a recovery', () => {
      watchdog('repaired', 'info');
      expect(live.status().watcher).toBe('ok');
      watchdog('repair_failed', 'error');
      expect(live.status().watcher).toBe('alert');
      watchdog('recovered', 'info');
      expect(live.status().watcher).toBe('ok');
    });

    it('does not move on steps that have not ended in either way', () => {
      watchdog('port_closed', 'warn');
      watchdog('repair_started', 'info');
      watchdog('adb_unreachable', 'warn');
      expect(live.status().watcher).toBe('unknown');
      watchdog('repair_failed', 'error');
      watchdog('port_closed', 'warn');
      expect(live.status().watcher).toBe('alert');
    });

    it('says nothing while the agent is off, since the watcher lives inside it', () => {
      watchdog('repair_failed', 'error');
      advance(30_000);
      answer(tvs(false));
      expect(live.status().watcher).toBe('unknown');
      advance(30_000);
      answer(tvs(true));
      expect(live.status().watcher).toBe('alert');
    });

    it('lets old evidence expire, because nobody was listening in the meantime', () => {
      config.watchdogTtlMs = 60_000;
      watchdog('repair_failed', 'error');
      advance(30_000);
      http.match(TVS_READ).forEach((request) => request.flush(tvs(true)));
      expect(live.status().watcher).toBe('alert');
      advance(70_000);
      http.match(TVS_READ).forEach((request) => request.flush(tvs(true)));
      expect(live.status().watcher).toBe('unknown');
    });
  });

  describe('polling', () => {
    beforeEach(() => {
      signIn();
      watch();
      answer();
    });

    it('asks again every 30 seconds while the tab is visible', () => {
      http.expectNone(TVS_READ);
      advance(29_000);
      http.expectNone(TVS_READ);
      advance(1_000);
      answer(tvs(false));
      expect(live.status().agent).toBe('offline');
      advance(30_000);
      answer(tvs(true));
      expect(live.status().agent).toBe('online');
    });

    it('does not pile a request on top of one that has not answered', () => {
      advance(30_000);
      const slow = http.expectOne(TVS_READ);
      advance(90_000);
      http.expectNone(TVS_READ);
      slow.flush(tvs(true));
      advance(30_000);
      http.expectOne(TVS_READ).flush(tvs(true));
    });

    it('gives up on a read that never answers, so the state is never stuck behind it', () => {
      advance(30_000);
      const stuck = http.expectOne(TVS_READ);
      advance(120_000);
      expect(stuck.cancelled).toBe(true);
      answer(tvs(false));
      expect(live.status().agent).toBe('offline');
    });

    it('stops while the tab is hidden and asks again on coming back', () => {
      setVisibility('hidden');
      expect(events.observed).toBe(false);
      advance(120_000);
      http.expectNone(TVS_READ);
      setVisibility('visible');
      answer(tvs(false));
      expect(events.observed).toBe(true);
      expect(live.status().agent).toBe('offline');
    });
  });

  describe('without network', () => {
    beforeEach(() => {
      signIn();
      watch();
      answer(tvs(true));
    });

    it('makes no call, keeps the last value and shows no error', () => {
      online.set(false);
      TestBed.tick();
      advance(120_000);
      http.expectNone(TVS_READ);
      expect(events.observed).toBe(false);
      expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
    });

    it('asks again as soon as the network is back', () => {
      online.set(false);
      TestBed.tick();
      online.set(true);
      TestBed.tick();
      answer(tvs(false));
      expect(events.observed).toBe(true);
      expect(live.status().agent).toBe('offline');
    });

    it('does not blame the service for a call that failed because the device lost the network', () => {
      advance(30_000);
      const request = http.expectOne(TVS_READ);
      online.set(false);
      request.error(new ProgressEvent('error'), { status: 0 });
      expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
    });
  });

  describe('while the server is replaced', () => {
    const fail = () =>
      http
        .match(TVS_READ)
        .forEach((request) => request.flush('<html>', { status: 503, statusText: 'x' }));

    beforeEach(() => {
      signIn();
      watch();
      answer(tvs(true));
      advance(30_000);
    });

    it('keeps the last state for the quiet time and asks again with growing pauses', () => {
      fail();
      for (const pause of [1_000, 2_000, 4_000, 8_000]) {
        expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
        advance(pause - 1);
        http.expectNone(TVS_READ);
        advance(1);
        fail();
      }
      advance(8_000);
      fail();
      expect(live.status()).toMatchObject({ agent: 'unknown', serviceDown: true });
      advance(8_000);
      answer(tvs(true));
      expect(live.status()).toMatchObject({ agent: 'online', serviceDown: false });
    });

    it('a server that has just started and does not know the PC yet is waited for', () => {
      answer(tvs(true));
      emit('tv.state', { agentOnline: true });
      emit('error', '');
      emit('tv.state', { agentOnline: false });
      answer(tvs(false));
      expect(live.status().agent).toBe('online');
      advance(1_000);
      answer(tvs(true));
      expect(live.status().agent).toBe('online');
    });

    it('a PC that does not come back is shown as off after the quiet time', () => {
      answer(tvs(true));
      emit('tv.state', { agentOnline: true });
      emit('error', '');
      emit('tv.state', { agentOnline: false });
      for (let passed = 0; passed < QUIET_DROP_MS * 2; passed += 1_000) {
        advance(1_000);
        http.match(TVS_READ).forEach((request) => request.flush(tvs(false)));
      }
      // Each answer of the server that is back restarts nothing: the time is counted from the cut.
      expect(live.status().agent).toBe('offline');
    });

    it('without a drop the PC that goes off is shown at once', () => {
      answer(tvs(true));
      emit('tv.state', { agentOnline: true });
      emit('tv.state', { agentOnline: false });
      answer(tvs(false));
      expect(live.status().agent).toBe('offline');
    });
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

  describe('leaving', () => {
    beforeEach(() => signIn());

    it('cancels the request in flight, the timer and the stream when the screen goes away', () => {
      const stop = watch();
      const slow = http.expectOne(TVS_READ);
      expect(events.observed).toBe(true);
      stop();
      TestBed.tick();
      expect(slow.cancelled).toBe(true);
      expect(events.observed).toBe(false);
      advance(120_000);
      http.expectNone(TVS_READ);
    });

    it('keeps going while someone is still watching', () => {
      const first = watch();
      answer();
      const second = watch();
      first();
      first();
      TestBed.tick();
      expect(events.observed).toBe(true);
      advance(30_000);
      http.expectOne(TVS_READ).flush(tvs(true));
      second();
      TestBed.tick();
      expect(events.observed).toBe(false);
    });

    it('asks at once when the screen comes back', () => {
      const stop = watch();
      answer(tvs(true));
      stop();
      TestBed.tick();
      watch();
      answer(tvs(false));
      expect(open).toHaveBeenCalledTimes(2);
      expect(live.status().agent).toBe('offline');
    });

    it('cancels everything and forgets what it knew when the session ends', () => {
      watch();
      answer(tvs(true));
      watchdog('repair_failed', 'error');
      advance(30_000);
      const pending = http.expectOne(TVS_READ);
      session.clear('anonymous');
      TestBed.tick();
      expect(pending.cancelled).toBe(true);
      expect(events.observed).toBe(false);
      expect(live.status()).toEqual({
        userName: null,
        agent: 'unknown',
        watcher: 'unknown',
        serviceDown: false,
        agentLinked: null,
      });
      advance(120_000);
      http.expectNone(TVS_READ);
    });
  });
  describe('a guest with the TV', () => {
    const TV = ['module:tv', 'tv:control'];

    it('reads the state and opens the stream of their own TV', () => {
      signIn('guest', { id: 'g1', permissions: TV });
      watch();
      answer(tvs(true));
      expect(live.status().agent).toBe('online');
      expect(open).toHaveBeenCalledTimes(1);
      expect(open.mock.calls[0][0]).toBe('/api/v1/tv/events');
    });

    it('never asks for the computer-down notices, which the home no longer shows to anyone', () => {
      signIn('guest', { id: 'g1', permissions: TV });
      watch();
      answer();
      advance(30_000);
      answer();
      http.expectNone(ALERTS);
    });

    it('does not borrow what the owner left remembered in the same browser', () => {
      localStorage.setItem('uniover.home.agent.v2.1', 'online');
      signIn('guest', { id: 'g1', permissions: TV });
      watch();
      expect(live.status().agent).toBe('unknown');
      answer(tvs(false));
      expect(live.status().agent).toBe('offline');
      expect(localStorage.getItem('uniover.home.agent.v2.g1')).toBe('offline');
      expect(localStorage.getItem('uniover.home.agent.v2.1')).toBe('online');
    });

    it('stops reading as soon as the TV permission is taken away', () => {
      signIn('guest', { id: 'g1', permissions: TV });
      watch();
      const pending = http.expectOne(TVS_READ);
      signIn('guest', { id: 'g1', permissions: ['module:training'] });
      TestBed.tick();
      expect(pending.cancelled).toBe(true);
      expect(events.observed).toBe(false);
    });

    it('drops what the previous account knew when another one takes the browser', () => {
      signIn('owner');
      watch();
      answer(tvs(true));
      expect(live.status().agent).toBe('online');

      // Sem passar por "sair": o mesmo navegador passa direto para a conta do convidado.
      signIn('guest', { id: 'g1', permissions: TV });
      TestBed.tick();
      expect(live.status()).toMatchObject({ agent: 'unknown', agentLinked: null });
      answer(tvs(false));
      expect(live.status().agent).toBe('offline');
      http.expectNone(ALERTS);
    });

    it('does not carry the "no agent" memory of one account to the next', () => {
      localStorage.setItem('uniover.home.agent.v2.1', 'none');
      signIn('guest', { id: 'g1', permissions: TV });
      watch();
      expect(live.status().agentLinked).toBeNull();
      expect(live.loading()).toBe(false);
      advance(400);
      expect(live.loading()).toBe(true);
      answer(tvs(true));
      expect(live.status()).toMatchObject({ agent: 'online', agentLinked: true });
    });
  });

  describe('account without an agent', () => {
    beforeEach(() => signIn());

    it('says there is no agent linked, and never shows a wait for it', () => {
      watch();
      answer(NO_TVS);
      expect(live.status()).toMatchObject({ agent: 'unknown', agentLinked: false });
      advance(10_000);
      expect(live.loading()).toBe(false);
      expect(localStorage.getItem('uniover.home.agent.v2.1')).toBe('none');
    });

    it('opens already knowing it, so the wait never flashes again', () => {
      localStorage.setItem('uniover.home.agent.v2.1', 'none');
      watch();
      expect(live.status().agentLinked).toBe(false);
      advance(8_000);
      expect(live.loading()).toBe(false);
      answer(NO_TVS);
      expect(live.status().agentLinked).toBe(false);
    });

    it('comes back as soon as the API says an agent was linked', () => {
      localStorage.setItem('uniover.home.agent.v2.1', 'none');
      watch();
      answer(tvs(true));
      expect(live.status()).toMatchObject({ agent: 'online', agentLinked: true });
      expect(localStorage.getItem('uniover.home.agent.v2.1')).toBe('online');
    });

    it('reads a body without the field as linked (older API)', () => {
      watch();
      answer(tvs(false));
      expect(live.status()).toMatchObject({ agent: 'offline', agentLinked: true });
    });

    it('follows the stream: unlinked, then linked again', () => {
      watch();
      answer(tvs(true));
      emit('tv.state', { agentOnline: true });
      emit('tv.state', { agentOnline: false, agentLinked: false });
      answer(NO_TVS);
      expect(live.status().agentLinked).toBe(false);
      emit('tv.state', { agentOnline: true, agentLinked: true });
      answer(tvs(true));
      expect(live.status()).toMatchObject({ agent: 'online', agentLinked: true });
    });
  });

  describe('never asks for computer alerts', () => {
    it('does not call the alerts route, not even for the owner', () => {
      signIn();
      watch();
      answer();
      advance(60_000);
      answer();
      http.expectNone(ALERTS);
    });
  });
});
