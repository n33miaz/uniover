import { TestBed } from '@angular/core/testing';
import { AuthService } from '../auth/auth.service';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { SessionState } from '../session/session-state';
import { CLIENT_EVENTS_PATH } from './client-telemetry';
import {
  A,
  B,
  LAST_ACCOUNT_KEY,
  LEGACY_KEY,
  clearTelemetryStorage,
  jwtOf,
  keyOf,
  setup,
  signIn,
  stored,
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
});
