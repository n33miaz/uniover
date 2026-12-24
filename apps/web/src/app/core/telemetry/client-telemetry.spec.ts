import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '../auth/auth.service';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { QUIET_REQUEST } from '../connectivity/quiet-request';
import { ResumeGrace } from '../connectivity/resume-grace';
import { SessionState } from '../session/session-state';
import {
  CLIENT_EVENTS_PATH,
  ClientTelemetry,
  TELEMETRY_CONFIG,
  type TelemetryConfig,
  moduleOfApiPath,
} from './client-telemetry';

const LEGACY_KEY = 'uniover.telemetry.queue';
const LAST_ACCOUNT_KEY = 'uniover.telemetry.last-account';
const A = 'conta-a';
const B = 'conta-b';
const keyOf = (account: string) => `${LEGACY_KEY}.${account}`;

/** Um JWT só com o `sub` (o app só lê o payload para saber de quem é o token; quem valida é a API). */
function jwtOf(sub: string): string {
  const part = (value: object) =>
    btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${part({ alg: 'none' })}.${part({ sub })}.assinatura`;
}

/** Um erro cuja pilha aponta para um arquivo do próprio app. */
function errorAt(file: string, name = 'TypeError', position = '1:20345'): Error {
  const error = new Error('senha=1234');
  error.name = name;
  error.stack = `${name}: senha=1234\n    at x (${window.location.origin}/${file}:${position})`;
  return error;
}

/** O evento do navegador; o ambiente de teste não tem `SecurityPolicyViolationEvent`. */
function violate(fields: Partial<SecurityPolicyViolationEvent> = {}): void {
  const event = new Event('securitypolicyviolation', { bubbles: true });
  document.dispatchEvent(
    Object.assign(event, {
      effectiveDirective: 'script-src-elem',
      disposition: 'enforce',
      blockedURI: 'https://bloqueado.exemplo/segredo.js?token=abc',
      sample: 'amostra-do-codigo',
      sourceFile: `${window.location.origin}/chunk-AB12CD34.js`,
      lineNumber: 1,
      columnNumber: 20345,
      ...fields,
    }),
  );
}

function signIn(account: string, expiresInSeconds = 600) {
  const session = TestBed.inject(SessionState);
  session.setToken(jwtOf(account), expiresInSeconds);
  session.setUser({
    id: account,
    email: `${account}@exemplo.com`,
    displayName: account,
    role: 'owner',
  });
}

interface Stored {
  account: string;
  event: Record<string, unknown>;
}
const stored = (account = A): Stored[] =>
  JSON.parse(window.localStorage.getItem(keyOf(account)) ?? '[]') as Stored[];

const baseConfig: TelemetryConfig = {
  queueMax: 20,
  batchMax: 20,
  flushDelayMs: 8_000,
  retryMs: 60_000,
  dedupeMs: 30_000,
  sessionMax: 100,
  earlyMax: 5,
  cspMax: 5,
  sampling: {
    'client-error': 1,
    'http-failure': 1,
    'command-failure': 1,
    'command-slow': 1,
    'csp-violation': 1,
  },
  random: () => 0,
};

/** `null` abre o app sem conta conhecida (a tela de entrada). */
function setup(overrides: Partial<TelemetryConfig> = {}, account: string | null = A) {
  TestBed.configureTestingModule({
    providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: TELEMETRY_CONFIG, useValue: { ...baseConfig, ...overrides } },
    ],
  });
  // Sem a dica da última sessão, que daria uma conta conhecida desde a partida.
  if (account === null) window.localStorage.removeItem('uniover.account-id');
  else signIn(account);
  return {
    telemetry: TestBed.inject(ClientTelemetry),
    backend: TestBed.inject(HttpTestingController),
  };
}

describe('ClientTelemetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    for (const account of [A, B]) window.localStorage.removeItem(keyOf(account));
    window.localStorage.removeItem(LEGACY_KEY);
    window.localStorage.removeItem(LAST_ACCOUNT_KEY);
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const account of [A, B]) window.localStorage.removeItem(keyOf(account));
    window.localStorage.removeItem(LEGACY_KEY);
    window.localStorage.removeItem(LAST_ACCOUNT_KEY);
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

  describe('per account', () => {
    it('keeps each event with the account that made it, under that account key, and sends only the event', async () => {
      const { telemetry, backend } = setup();
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
      expect(stored(A)[0].account).toBe(A);
      await vi.advanceTimersByTimeAsync(8_100);
      const request = backend.expectOne(CLIENT_EVENTS_PATH);
      const sent = (request.request.body as { events: Record<string, unknown>[] }).events[0];
      // A marca da conta fica no aparelho: o servidor sabe quem enviou pela sessão, não por algo que o aparelho diga.
      expect(sent).not.toHaveProperty('account');
      request.flush(null, { status: 204, statusText: 'ok' });
    });

    it('signing out and in as another account never sends, nor keeps, what the first one left', async () => {
      const { telemetry, backend } = setup();
      TestBed.inject(ConnectivityService).online.set(false);
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      expect(stored(A)).toHaveLength(1);

      TestBed.inject(SessionState).clear('anonymous');
      signIn(B);
      TestBed.inject(ConnectivityService).online.set(true);
      await vi.advanceTimersByTimeAsync(70_000);

      backend.expectNone(CLIENT_EVENTS_PATH);
      expect(telemetry.pending).toBe(0);
      expect(window.localStorage.getItem(keyOf(A))).toBeNull();
    });

    it('discards the previous queue as soon as the session account changes', () => {
      const { telemetry } = setup();
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      expect(stored(A)).toHaveLength(1);

      TestBed.inject(SessionState).clear('anonymous');
      signIn(B);
      TestBed.tick();

      expect(telemetry.pending).toBe(0);
      expect(window.localStorage.getItem(keyOf(A))).toBeNull();
      expect(window.localStorage.getItem(LAST_ACCOUNT_KEY)).toBe(B);
    });

    it('after logout and reload, discards the last account queue when another account signs in', () => {
      const { telemetry } = setup();
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      expect(window.localStorage.getItem(LAST_ACCOUNT_KEY)).toBe(A);
      expect(stored(A)).toHaveLength(1);

      // A página fechou antes de a instância observar o logout; a nova partida não recebe a dica da conta antiga.
      TestBed.resetTestingModule();
      window.localStorage.removeItem('uniover.account-id');
      const { telemetry: reloaded } = setup({}, B);

      expect(reloaded.pending).toBe(0);
      expect(window.localStorage.getItem(keyOf(A))).toBeNull();
      expect(window.localStorage.getItem(LAST_ACCOUNT_KEY)).toBe(B);
    });

    it('after reload, keeps the queue when the same account returns', () => {
      const { telemetry } = setup();
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      expect(stored(A)).toHaveLength(1);

      TestBed.resetTestingModule();
      window.localStorage.removeItem('uniover.account-id');
      const { telemetry: reloaded } = setup({}, A);

      expect(reloaded.pending).toBe(1);
      expect(stored(A)).toHaveLength(1);
      expect(window.localStorage.getItem(LAST_ACCOUNT_KEY)).toBe(A);
    });

    it('the new account queue is its own: its events go out with its own session', async () => {
      const { telemetry, backend } = setup();
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      TestBed.inject(SessionState).clear('anonymous');
      signIn(B);
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-b' });
      await vi.advanceTimersByTimeAsync(8_100);
      const request = backend.expectOne(CLIENT_EVENTS_PATH);
      const codes = (request.request.body as { events: { code: string }[] }).events.map(
        (e) => e.code,
      );
      expect(codes).toEqual(['da-conta-b']);
      request.flush(null, { status: 204, statusText: 'ok' });
    });

    it('without a known account nothing is stored on the device nor waits to be sent', () => {
      const { telemetry } = setup();
      TestBed.inject(SessionState).clear('anonymous');
      telemetry.record({ kind: 'client-error', code: 'Error' });
      expect(telemetry.pending).toBe(0);
      expect(stored(A)).toEqual([]);
    });

    it('does not send while the session in use is not the account that owns the queue', async () => {
      const { telemetry, backend } = setup();
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'network' });
      // O token em uso não é da conta dona da fila (`bearerOf` só devolve o dela): nada sai.
      vi.spyOn(TestBed.inject(SessionState), 'bearerOf').mockReturnValue(null);
      vi.spyOn(TestBed.inject(AuthService), 'accessToken').mockResolvedValue(null);
      await vi.advanceTimersByTimeAsync(8_100);
      backend.expectNone(CLIENT_EVENTS_PATH);
      expect(telemetry.pending).toBe(1);
    });

    it('sends the batch with the explicit token of the account that owns the queue', async () => {
      const { telemetry, backend } = setup();
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      await vi.advanceTimersByTimeAsync(8_100);
      const request = backend.expectOne(CLIENT_EVENTS_PATH);
      expect(request.request.headers.get('Authorization')).toBe(`Bearer ${jwtOf(A)}`);
      request.flush(null, { status: 204, statusText: 'ok' });
    });

    it('race: the session turns into another account while the token renews, and nothing is sent', async () => {
      // Token de A quase vencido: o envio espera a renovação antes de montar o lote.
      const { telemetry, backend } = setup({}, A);
      TestBed.inject(SessionState).setToken(jwtOf(A), 30);
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      let finish: (token: string | null) => void = () => undefined;
      vi.spyOn(TestBed.inject(AuthService), 'accessToken').mockReturnValue(
        new Promise<string | null>((resolve) => (finish = resolve)),
      );

      await vi.advanceTimersByTimeAsync(8_100);
      // Durante a espera, outra aba entra com B e a renovação devolve o token de B.
      TestBed.inject(SessionState).clear('anonymous');
      signIn(B);
      TestBed.tick();
      finish(jwtOf(B));
      await vi.advanceTimersByTimeAsync(0);

      backend.expectNone(CLIENT_EVENTS_PATH);
      expect(telemetry.pending).toBe(0);
      expect(window.localStorage.getItem(keyOf(A))).toBeNull();
    });

    it('race: the token of the account that owns the queue is the one renewed, and then it goes out', async () => {
      const { telemetry, backend } = setup({}, A);
      TestBed.inject(SessionState).setToken(jwtOf(A), 30);
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      vi.spyOn(TestBed.inject(AuthService), 'accessToken').mockImplementation(async () => {
        TestBed.inject(SessionState).setToken(jwtOf(A), 600);
        return jwtOf(A);
      });

      await vi.advanceTimersByTimeAsync(8_100);
      const request = backend.expectOne(CLIENT_EVENTS_PATH);
      expect(request.request.headers.get('Authorization')).toBe(`Bearer ${jwtOf(A)}`);
      request.flush(null, { status: 204, statusText: 'ok' });
    });

    it('a 401 keeps the batch and asks for a renewal', async () => {
      const { telemetry, backend } = setup();
      const renew = vi.spyOn(TestBed.inject(AuthService), 'renew').mockResolvedValue('renewed');
      telemetry.record({ kind: 'command-failure', module: 'tv', code: 'da-conta-a' });
      await vi.advanceTimersByTimeAsync(8_100);
      backend.expectOne(CLIENT_EVENTS_PATH).flush(null, { status: 401, statusText: 'x' });
      await vi.advanceTimersByTimeAsync(0);
      expect(renew).toHaveBeenCalledTimes(1);
      expect(telemetry.pending).toBe(1);
    });

    it('drops the queue from before accounts existed (the key without an account)', () => {
      window.localStorage.setItem(LEGACY_KEY, '[{"id":"x"}]');
      setup();
      expect(window.localStorage.getItem(LEGACY_KEY)).toBeNull();
    });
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
