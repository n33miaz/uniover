import { TestBed } from '@angular/core/testing';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { ApiProblem } from './api-problem';
import { LOGOUT_WAIT_MS } from './auth-api';
import { reply, setupAuthApi } from './auth-api-test-kit';

describe('AuthApi', () => {
  const { fetchFn, api, lastCall } = setupAuthApi();

  it('turns an error response into an ApiProblem with kind and Retry-After', async () => {
    fetchFn.mockResolvedValue(
      reply(429, { type: 'https://uniover.app/problems/login-locked' }, { 'Retry-After': '90' }),
    );
    const error = await api()
      .login('a@b.c', 'x')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiProblem);
    expect((error as ApiProblem).kind).toBe('login-locked');
    expect((error as ApiProblem).retryAfterSeconds).toBe(90);
  });

  it('reports a network failure to the connectivity service and throws status 0', async () => {
    const connectivity = TestBed.inject(ConnectivityService);
    const failure = vi.spyOn(connectivity, 'reportRequestFailure');
    fetchFn.mockRejectedValue(new TypeError('Failed to fetch'));
    const error = (await api()
      .refresh()
      .catch((e: unknown) => e)) as ApiProblem;
    expect(error.isNetwork).toBe(true);
    expect(failure).toHaveBeenCalled();
  });

  it('reports success to the connectivity service when the server answers, even with an error status', async () => {
    const connectivity = TestBed.inject(ConnectivityService);
    const success = vi.spyOn(connectivity, 'reportRequestSuccess');
    fetchFn.mockResolvedValue(reply(401, {}));
    await api()
      .refresh()
      .catch(() => undefined);
    expect(success).toHaveBeenCalled();
  });

  describe('an answer written on the way, while the server is replaced', () => {
    const page = (status: number) =>
      new Response('<html></html>', { status, headers: { 'content-type': 'text/html' } });
    const calls = [
      ['a call', () => api().refresh()],
      ['the version', () => api().deploymentVersion()],
    ] as const;

    beforeEach(() => TestBed.inject(ConnectivityService).serverState.set('waking'));

    it.each(calls.flatMap(([name, run]) => [502, 503, 504].map((s) => [s, name, run] as const)))(
      'a %i page of the proxy to %s is "no answer": the server is still away',
      async (status, _name, run) => {
        fetchFn.mockResolvedValue(page(status));
        await expect(run()).rejects.toMatchObject({ status: 0 });
        expect(TestBed.inject(ConnectivityService).serverState()).toBe('waking');
      },
    );

    it.each(calls)('a 503 written by the API to %s says the server is back', async (_name, run) => {
      fetchFn.mockResolvedValue(reply(503, {}, { 'content-type': 'application/problem+json' }));
      await expect(run()).rejects.toMatchObject({ status: 503 });
      expect(TestBed.inject(ConnectivityService).serverState()).toBe('ok');
    });
  });

  it('cuts a held request to leave, so its late answer never deletes the cookie of the next sign-in', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fetchFn.mockImplementation(
        (_url: string, init: RequestInit) =>
          new Promise((_, reject) =>
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('', 'AbortError')),
            ),
          ),
      );
      let error: unknown;
      api()
        .logout('jwt')
        .catch((e: unknown) => (error = e));
      await vi.advanceTimersByTimeAsync(LOGOUT_WAIT_MS - 1);
      expect(error).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(error).toMatchObject({ status: 0 });

      // The renewal is never cut: the cookie it rotated would be lost.
      fetchFn.mockClear();
      void api().refresh();
      await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled());
      expect(lastCall().init.signal ?? null).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never caches and always sends same-origin credentials (the HttpOnly cookie)', async () => {
    fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 1 }));
    await api().refresh();
    expect(lastCall().init.cache).toBe('no-store');
    expect(lastCall().init.credentials).toBe('same-origin');
  });

  describe('Idempotency-Key', () => {
    const keyOfLastCall = () => lastCall().headers['Idempotency-Key'];

    it('rewrite routes carry a UUID key; read and login/refresh calls do not', async () => {
      fetchFn.mockResolvedValue(new Response(null, { status: 204 }));
      await api().revokeGuest('jwt', 'g-1');
      expect(keyOfLastCall()).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );

      await api().removePasskey('jwt', 'p-1');
      expect(keyOfLastCall()).toBeDefined();
      await api().revokeSession('jwt', 's-1');
      expect(keyOfLastCall()).toBeDefined();
      await api().revokeOtherSessions('jwt');
      expect(keyOfLastCall()).toBeDefined();

      fetchFn.mockResolvedValue(reply(200, []));
      await api().guests('jwt');
      expect(keyOfLastCall()).toBeUndefined();
      fetchFn.mockImplementation(async () => reply(200, { accessToken: 't', expiresIn: 1 }));
      await api().refresh();
      expect(keyOfLastCall()).toBeUndefined();
      await api().login('a@b.c', 'senha');
      expect(keyOfLastCall()).toBeUndefined();
    });

    it('resending the same action after a network failure reuses the key', async () => {
      fetchFn.mockRejectedValueOnce(new TypeError('Failed to fetch'));
      await api()
        .updateMe('jwt', 'Ana')
        .catch(() => undefined);
      const first = keyOfLastCall();

      fetchFn.mockResolvedValue(reply(200, { id: 'u1' }));
      await api().updateMe('jwt', 'Ana');
      expect(keyOfLastCall()).toBe(first);
    });

    it('a server error keeps the key; a definitive answer (success or 4xx) makes the next attempt use a new one', async () => {
      fetchFn.mockResolvedValueOnce(reply(503, {}));
      await api()
        .revokeGuest('jwt', 'g-1')
        .catch(() => undefined);
      const first = keyOfLastCall();

      fetchFn.mockResolvedValueOnce(
        reply(403, { type: 'https://uniover/problems/step-up-required', title: 'x' }),
      );
      await api()
        .revokeGuest('jwt', 'g-1')
        .catch(() => undefined);
      expect(keyOfLastCall()).toBe(first);

      // A API guardou a recusa sob a chave: a próxima tentativa da ação precisa de chave nova.
      fetchFn.mockResolvedValueOnce(new Response(null, { status: 204 }));
      await api().revokeGuest('jwt', 'g-1');
      const afterRefusal = keyOfLastCall();
      expect(afterRefusal).not.toBe(first);

      fetchFn.mockResolvedValueOnce(new Response(null, { status: 204 }));
      await api().revokeGuest('jwt', 'g-1');
      expect(keyOfLastCall()).not.toBe(afterRefusal);
    });

    it('another body is another action and gets its own key', async () => {
      fetchFn.mockRejectedValue(new TypeError('Failed to fetch'));
      await api()
        .updateMe('jwt', 'Ana')
        .catch(() => undefined);
      const ana = keyOfLastCall();
      await api()
        .updateMe('jwt', 'Bia')
        .catch(() => undefined);
      expect(keyOfLastCall()).not.toBe(ana);
    });
  });
});
