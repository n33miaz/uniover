import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { QUIET_REQUEST } from '../connectivity/quiet-request';
import { ResumeGrace } from '../connectivity/resume-grace';
import { SessionState } from '../session/session-state';
import { CLIENT_EVENTS_PATH, moduleOfApiPath } from './client-telemetry';
import {
  A,
  B,
  baseConfig,
  clearTelemetryStorage,
  errorAt,
  jwtOf,
  keyOf,
  setup,
  signIn,
  stored,
  violate,
} from './client-telemetry-test-kit';

describe('ClientTelemetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearTelemetryStorage();
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearTelemetryStorage();
  });

  it('sends the queued events in one authenticated batch after the delay, marked as quiet', async () => {
    const { telemetry, backend } = setup();
    telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
    telemetry.record({
      kind: 'command-failure',
      module: 'pc',
      code: 'timeout',
      transport: 'direct',
    });
    backend.expectNone(CLIENT_EVENTS_PATH);
    await vi.advanceTimersByTimeAsync(8_100);
    const request = backend.expectOne(CLIENT_EVENTS_PATH);
    expect(request.request.method).toBe('POST');
    expect(request.request.context.get(QUIET_REQUEST)).toBe(true);
    const events = (request.request.body as { events: Record<string, unknown>[] }).events;
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      kind: 'command-failure',
      module: 'tv',
      code: 'network',
      visibility: 'visible',
      grace: false,
    });
    expect(events[1]).toMatchObject({ module: 'pc', transport: 'direct' });
    expect(typeof events[0]['id']).toBe('string');
    expect(typeof events[0]['version']).toBe('string');
    request.flush(null, { status: 204, statusText: 'No Content' });
    await vi.advanceTimersByTimeAsync(0);
    expect(telemetry.pending).toBe(0);
    expect(stored()).toEqual([]);
  });

  it('collapses a repeated event inside the window and counts it again after', async () => {
    const { telemetry } = setup();
    telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
    telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
    expect(telemetry.pending).toBe(1);
    await vi.advanceTimersByTimeAsync(31_000);
    telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
    expect(telemetry.pending).toBe(2);
  });

  it('samples by kind', () => {
    const { telemetry } = setup({
      sampling: { ...baseConfig.sampling, 'http-failure': 0.5 },
      random: () => 0.7,
    });
    telemetry.record({ kind: 'http-failure', module: 'tv', code: 'network', status: 0 });
    expect(telemetry.pending).toBe(0);
    telemetry.record({ kind: 'client-error', code: 'TypeError' });
    expect(telemetry.pending).toBe(1);
  });

  it('keeps the queue short: the oldest events leave first', () => {
    const { telemetry } = setup({ queueMax: 3, dedupeMs: 0 });
    for (let i = 0; i < 5; i++) {
      telemetry.record({ kind: 'command-failure', module: 'tv', code: `c${i}` });
    }
    expect(telemetry.pending).toBe(3);
    expect(stored().map((item) => item.event['code'])).toEqual(['c2', 'c3', 'c4']);
  });

  it('stops accepting after the session cap, so a failure loop does not fill queue or database', () => {
    const { telemetry } = setup({ sessionMax: 2, dedupeMs: 0 });
    for (let i = 0; i < 10; i++) {
      telemetry.record({ kind: 'command-failure', module: 'tv', code: `c${i}` });
    }
    expect(telemetry.pending).toBe(2);
  });

  it('does not send offline or inside the grace period; it tries again later', async () => {
    const { telemetry, backend } = setup();
    const connectivity = TestBed.inject(ConnectivityService);
    connectivity.online.set(false);
    telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
    await vi.advanceTimersByTimeAsync(8_100);
    backend.expectNone(CLIENT_EVENTS_PATH);

    connectivity.online.set(true);
    TestBed.inject(ResumeGrace).begin();
    await vi.advanceTimersByTimeAsync(60_100);
    backend.expectOne(CLIENT_EVENTS_PATH).flush(null, { status: 204, statusText: 'ok' });
  });

  it('keeps the batch when the server cannot take it now, and drops it when the server refuses it for good', async () => {
    const { telemetry, backend } = setup();
    telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
    await vi.advanceTimersByTimeAsync(8_100);
    backend.expectOne(CLIENT_EVENTS_PATH).flush('x', { status: 503, statusText: 'fora' });
    await vi.advanceTimersByTimeAsync(0);
    expect(telemetry.pending).toBe(1);

    await vi.advanceTimersByTimeAsync(60_100);
    backend.expectOne(CLIENT_EVENTS_PATH).flush('x', { status: 400, statusText: 'inválido' });
    await vi.advanceTimersByTimeAsync(0);
    expect(telemetry.pending).toBe(0);
  });

  it('keeps the batch on 429', async () => {
    const { telemetry, backend } = setup();
    telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
    await vi.advanceTimersByTimeAsync(8_100);
    backend.expectOne(CLIENT_EVENTS_PATH).flush('x', { status: 429, statusText: 'muitos' });
    await vi.advanceTimersByTimeAsync(0);
    expect(telemetry.pending).toBe(1);
  });

  it('restores the queue saved by a previous visit, ignoring junk', () => {
    const event = { id: 'a', at: '2026-11-10T10:00:00Z', kind: 'client-error' };
    window.localStorage.setItem(
      keyOf(A),
      JSON.stringify([
        { account: A, event },
        { account: B, event: { ...event, id: 'b' } },
        { nope: true },
        'lixo',
      ]),
    );
    const { telemetry } = setup();
    expect(telemetry.pending).toBe(1);
  });

  it('survives corrupted storage', () => {
    window.localStorage.setItem(keyOf(A), '{não é json');
    const { telemetry } = setup();
    expect(telemetry.pending).toBe(0);
  });

  describe('before an account is known', () => {
    const codesOf = (body: unknown) =>
      (body as { events: { code: string }[] }).events.map((event) => event.code);

    it('sends an early error once someone signs in on the same page', async () => {
      const { telemetry, backend } = setup({}, null);
      telemetry.recordError(errorAt('chunk-AB12CD34.js'));
      await vi.advanceTimersByTimeAsync(70_000);
      backend.expectNone(CLIENT_EVENTS_PATH);

      signIn(A);
      TestBed.tick();
      expect(stored(A).map((item) => item.account)).toEqual([A]);
      await vi.advanceTimersByTimeAsync(8_100);

      const request = backend.expectOne(CLIENT_EVENTS_PATH);
      expect(request.request.headers.get('Authorization')).toBe(`Bearer ${jwtOf(A)}`);
      expect(codesOf(request.request.body)).toEqual(['TypeError:chunk-AB12CD34.js:1:20345']);
      request.flush(null, { status: 204, statusText: 'ok' });
      await vi.advanceTimersByTimeAsync(0);
      expect(telemetry.pending).toBe(0);
    });

    it('keeps the early records only in memory', () => {
      const { telemetry } = setup({}, null);
      const local = JSON.stringify(window.localStorage);
      const session = JSON.stringify(window.sessionStorage);
      telemetry.recordError(errorAt('chunk-AB12CD34.js'));
      violate();
      expect(JSON.stringify(window.localStorage)).toBe(local);
      expect(JSON.stringify(window.sessionStorage)).toBe(session);
    });

    it('a reload before the sign-in leaves nothing to send', async () => {
      const { telemetry } = setup({}, null);
      telemetry.recordError(errorAt('chunk-AB12CD34.js'));

      TestBed.resetTestingModule();
      const { telemetry: reloaded, backend } = setup({}, A);
      await vi.advanceTimersByTimeAsync(70_000);

      expect(reloaded.pending).toBe(0);
      backend.expectNone(CLIENT_EVENTS_PATH);
    });

    it('an account change discards the early records the first account took', async () => {
      const { telemetry, backend } = setup({}, null);
      telemetry.recordError(errorAt('chunk-AB12CD34.js'));
      signIn(A);
      TestBed.tick();
      expect(telemetry.pending).toBe(1);

      TestBed.inject(SessionState).clear('anonymous');
      TestBed.tick();
      signIn(B);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(70_000);

      expect(telemetry.pending).toBe(0);
      expect(stored(B)).toEqual([]);
      backend.expectNone(CLIENT_EVENTS_PATH);
    });

    it('keeps the newest five, after what the account already had waiting', () => {
      const event = { id: 'a', at: '2026-11-10T10:00:00Z', kind: 'client-error', code: 'antes' };
      window.localStorage.setItem(keyOf(A), JSON.stringify([{ account: A, event }]));
      const { telemetry } = setup({}, null);
      for (let i = 0; i < 7; i++) telemetry.record({ kind: 'client-error', code: `c${i}` });

      signIn(A);
      expect(telemetry.pending).toBe(6);
      expect(stored(A).map((item) => item.event['code'])).toEqual([
        'antes',
        'c2',
        'c3',
        'c4',
        'c5',
        'c6',
      ]);
    });
  });

  describe('content security policy reports', () => {
    it('becomes one record with the directive and the place, never the address nor the sample', async () => {
      const { backend } = setup();
      violate();
      await vi.advanceTimersByTimeAsync(8_100);
      const request = backend.expectOne(CLIENT_EVENTS_PATH);
      const { events } = request.request.body as { events: Record<string, unknown>[] };
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        kind: 'csp-violation',
        module: 'app',
        code: 'script-src-elem:chunk-AB12CD34.js:1:20345',
      });
      const raw = JSON.stringify(events);
      for (const secret of ['bloqueado', 'segredo', 'token', 'amostra']) {
        expect(raw).not.toContain(secret);
      }
      request.flush(null, { status: 204, statusText: 'ok' });
    });

    it('treats a report-only policy the same way, and fits the longest directive', () => {
      setup();
      violate({ disposition: 'report', effectiveDirective: 'require-trusted-types-for' });
      expect(stored().map((item) => item.event['code'])).toEqual([
        'require-trusted-types-for:nk-AB12CD34.js:1:20345',
      ]);
    });

    it('sends only the directive when the place is not a file of the app', () => {
      setup();
      violate({ sourceFile: 'chrome-extension://abcdef/content.js' });
      violate({ effectiveDirective: 'img-src', sourceFile: null as unknown as string });
      expect(stored().map((item) => item.event['code'])).toEqual(['script-src-elem', 'img-src']);
    });

    it('counts each directive once in the window, wherever it came from', async () => {
      const { telemetry } = setup();
      violate();
      violate({ lineNumber: 7 });
      expect(telemetry.pending).toBe(1);
      await vi.advanceTimersByTimeAsync(5_000);
      violate({ effectiveDirective: 'img-src' });
      expect(telemetry.pending).toBe(2);
    });

    it('stops at the cap of the visit, and other kinds still count', () => {
      const { telemetry } = setup({ dedupeMs: 0, cspMax: 2 });
      for (let i = 0; i < 6; i++) violate();
      expect(telemetry.pending).toBe(2);
      telemetry.record({ kind: 'client-error', code: 'Error' });
      expect(telemetry.pending).toBe(3);
    });

    it('stops listening when the app goes away', () => {
      const { telemetry } = setup();
      const record = vi.spyOn(telemetry, 'record');
      TestBed.resetTestingModule();
      violate();
      expect(record).not.toHaveBeenCalled();
    });
  });

  it('a 400 drops only the refused batch, once, and the next one still goes out', async () => {
    const { telemetry, backend } = setup({ batchMax: 1 });
    violate();
    telemetry.record({ kind: 'client-error', code: 'depois' });
    await vi.advanceTimersByTimeAsync(8_100);
    backend.expectOne(CLIENT_EVENTS_PATH).flush('x', { status: 400, statusText: 'inválido' });
    await vi.advanceTimersByTimeAsync(0);
    expect(telemetry.pending).toBe(1);

    await vi.advanceTimersByTimeAsync(60_100);
    const next = backend.expectOne(CLIENT_EVENTS_PATH);
    expect((next.request.body as { events: { code: string }[] }).events[0].code).toBe('depois');
    next.flush(null, { status: 204, statusText: 'ok' });
    await vi.advanceTimersByTimeAsync(120_000);
    backend.expectNone(CLIENT_EVENTS_PATH);
  });

  it('never leaves a message, a stack or a query string in what is sent', async () => {
    const { telemetry, backend } = setup();
    const error = new TypeError('senha=1234 digitada pelo usuário');
    telemetry.recordError(error);
    const http = new HttpErrorResponse({
      status: 502,
      url: '/api/v1/pc/text/minha-senha?x=segredo',
      headers: new HttpHeaders({ 'X-Trace-Id': '4bf92f3577b34da6a3ce929d0e0e4736' }),
    });
    telemetry.recordHttp('POST', '/api/v1/pc/text/minha-senha?x=segredo', http);
    await vi.advanceTimersByTimeAsync(8_100);
    const request = backend.expectOne(CLIENT_EVENTS_PATH);
    const raw = JSON.stringify(request.request.body);
    expect(raw).not.toContain('senha=1234');
    expect(raw).not.toContain('segredo');
    expect(raw).not.toContain('stack');
    expect(raw).toContain('TypeError');
    expect(raw).toContain('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(raw).not.toContain('minha-senha');
    expect(raw).toContain('/api/v1/pc/text/:x');
    request.flush(null, { status: 204, statusText: 'ok' });
  });

  it('marks events born inside the grace period and the visibility state', () => {
    const { telemetry } = setup();
    TestBed.inject(ResumeGrace).begin();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    telemetry.record({ kind: 'client-error', code: 'Error' });
    expect(stored()[0].event).toMatchObject({ grace: true, visibility: 'hidden' });
  });

  it('only records the HTTP failures that matter', () => {
    const { telemetry } = setup({ dedupeMs: 0 });
    const fail = (status: number) => new HttpErrorResponse({ status });
    telemetry.recordHttp('GET', '/api/v1/tv/state', fail(404));
    telemetry.recordHttp('GET', '/api/v1/tv/state', fail(401));
    telemetry.recordHttp('POST', '/api/v1/tv/key', fail(401));
    expect(telemetry.pending).toBe(0);
    telemetry.recordHttp('GET', '/api/v1/tv/state', fail(0));
    telemetry.recordHttp('GET', '/api/v1/tv/state', fail(503));
    telemetry.recordHttp('POST', '/api/v1/tv/key', fail(409));
    expect(telemetry.pending).toBe(3);
  });

  it('record never throws, even with garbage', () => {
    const { telemetry } = setup();
    expect(() =>
      telemetry.record({ kind: 'client-error', code: 123 as unknown as string, status: NaN }),
    ).not.toThrow();
  });
});

describe('moduleOfApiPath', () => {
  it('maps the API path to the module', () => {
    expect(moduleOfApiPath('/api/v1/tv/key')).toBe('tv');
    expect(moduleOfApiPath('/api/v1/pc/click')).toBe('pc');
    expect(moduleOfApiPath('/api/v1/training/sessions')).toBe('training');
    expect(moduleOfApiPath('/api/v1/identity/me')).toBe('app');
  });
});
