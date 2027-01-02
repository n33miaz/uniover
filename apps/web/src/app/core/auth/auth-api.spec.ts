import { TestBed } from '@angular/core/testing';
import { ApiProblem } from './api-problem';
import { SignOutMark } from './sign-out-mark';
import { reply, setupAuthApi } from './auth-api-test-kit';

describe('AuthApi', () => {
  const { fetchFn, api, lastCall } = setupAuthApi();

  it('reads the deployed version from the health route, outside the versioned API prefix', async () => {
    fetchFn.mockResolvedValue(reply(200, { commit: 'abc', version: '0.5.0' }));
    await expect(api().deploymentVersion()).resolves.toEqual({ commit: 'abc', version: '0.5.0' });
    expect(lastCall().url).toBe('/health/version');
  });

  it('login sends the client header and the credentials, with no Authorization', async () => {
    fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 600 }));
    await expect(api().login('a@b.c', 'senha')).resolves.toEqual({
      accessToken: 't',
      expiresIn: 600,
    });
    const { url, init, headers } = lastCall();
    expect(url).toBe('/api/v1/identity/auth/login');
    expect(init.method).toBe('POST');
    expect(headers['X-UniOver-Client']).toBe('web');
    expect(headers['Authorization']).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({ email: 'a@b.c', password: 'senha' });
  });

  it('sends authenticator and recovery codes in the login body', async () => {
    fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 600 }));
    await api().login('a@b.c', 'senha', '123456');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      email: 'a@b.c',
      password: 'senha',
      totpCode: '123456',
    });
    await api().login('a@b.c', 'senha', 'abc_DEF');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      email: 'a@b.c',
      password: 'senha',
      recoveryCode: 'abc_DEF',
    });
  });

  it('keeps reset secrets out of the URL and uses the public client header', async () => {
    fetchFn.mockResolvedValueOnce(reply(202));
    await api().requestPasswordRecovery('a@b.c');
    expect(lastCall().url).toBe('/api/v1/identity/auth/password/recovery');
    expect(lastCall().headers['X-UniOver-Client']).toBe('web');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ email: 'a@b.c' });

    fetchFn.mockResolvedValue(new Response(null, { status: 204 }));
    await api().resetPassword('secret-reset', 'senha-nova', '123456');
    expect(lastCall().url).toBe('/api/v1/identity/auth/password/reset');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      token: 'secret-reset',
      newPassword: 'senha-nova',
      totpCode: '123456',
    });
    await api().recoverPasswordWithCode('jwt', 'code-secret', 'senha-nova');
    expect(lastCall().url).toBe('/api/v1/identity/me/password/recover-with-code');
    expect(lastCall().headers['Authorization']).toBe('Bearer jwt');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      recoveryCode: 'code-secret',
      newPassword: 'senha-nova',
    });
    for (const [url] of fetchFn.mock.calls) {
      expect(url).not.toContain('secret-reset');
      expect(url).not.toContain('code-secret');
    }
  });

  it('changes the password with the code of the second factor only when there is one', async () => {
    fetchFn.mockResolvedValue(new Response(null, { status: 204 }));
    const bodies: [string | undefined, object][] = [
      [undefined, {}],
      ['123456', { totpCode: '123456' }],
      ['abc_DEF', { recoveryCode: 'abc_DEF' }],
    ];
    for (const [factor, extra] of bodies) {
      await api().changePassword('jwt', 'senha-atual', 'senha-nova', factor);
      expect(lastCall().url).toBe('/api/v1/identity/me/password');
      expect(JSON.parse(lastCall().init.body as string)).toEqual({
        currentPassword: 'senha-atual',
        newPassword: 'senha-nova',
        ...extra,
      });
    }
  });

  it('manages the authenticator with the password and one proof, all in the body', async () => {
    fetchFn.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api().disableTotp('jwt', 'senha-atual', '123456')).resolves.toBeUndefined();
    expect([lastCall().init.method, lastCall().url]).toEqual([
      'POST',
      '/api/v1/identity/me/totp/disable',
    ]);
    expect(lastCall().headers['Authorization']).toBe('Bearer jwt');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      password: 'senha-atual',
      totpCode: '123456',
    });

    fetchFn.mockResolvedValue(reply(200, { recoveryCodes: ['novo'] }));
    await expect(api().renewRecoveryCodes('jwt', 'senha-atual', 'abc_DEF')).resolves.toEqual({
      recoveryCodes: ['novo'],
    });
    expect(lastCall().url).toBe('/api/v1/identity/me/totp/recovery-codes');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      password: 'senha-atual',
      recoveryCode: 'abc_DEF',
    });
  });

  it.each([
    ['refresh', () => api().refresh(), '/api/v1/identity/auth/refresh'],
    ['logout', () => api().logout('t'), '/api/v1/identity/auth/logout'],
    ['stream-ticket', () => api().streamTicket('t'), '/api/v1/identity/auth/stream-ticket'],
  ])('%s is a POST with the client header', async (_name, call, path) => {
    fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 1 }));
    await call();
    expect(lastCall().url).toBe(path);
    expect(lastCall().init.method).toBe('POST');
    expect(lastCall().headers['X-UniOver-Client']).toBe('web');
  });

  it('the QR sign-in calls are POSTs with the client header; secret and code travel in the body, never in the URL', async () => {
    fetchFn.mockResolvedValue(reply(200, { status: 'pending' }));
    await api().qrStart();
    expect([lastCall().init.method, lastCall().url]).toEqual([
      'POST',
      '/api/v1/identity/auth/qr/start',
    ]);
    expect(lastCall().headers['Authorization']).toBeUndefined();

    await api().qrPoll('segredo-de-consulta');
    expect(lastCall().url).toBe('/api/v1/identity/auth/qr/poll');
    expect(lastCall().headers['X-UniOver-Client']).toBe('web');
    expect(lastCall().headers['Authorization']).toBeUndefined();
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ secret: 'segredo-de-consulta' });

    await api().qrInfo('jwt', 'CODIGO');
    expect(lastCall().url).toBe('/api/v1/identity/auth/qr/info');
    expect(lastCall().headers['Authorization']).toBe('Bearer jwt');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ code: 'CODIGO' });

    fetchFn.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api().qrApprove('jwt', 'CODIGO', 'minha-senha')).resolves.toBeUndefined();
    expect(lastCall().url).toBe('/api/v1/identity/auth/qr/approve');
    expect(lastCall().headers['X-UniOver-Client']).toBe('web');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      code: 'CODIGO',
      password: 'minha-senha',
    });
    await expect(api().qrDeny('jwt', 'CODIGO')).resolves.toBeUndefined();
    expect(lastCall().url).toBe('/api/v1/identity/auth/qr/deny');

    for (const [url] of fetchFn.mock.calls) {
      expect(url).not.toContain('segredo-de-consulta');
      expect(url).not.toContain('CODIGO');
    }
  });

  it('accepting an invite is a public POST with the client header; the secret goes in the body, never in the URL', async () => {
    fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 600 }));
    await api().acceptInvite('segredo-do-convite', 'ana@exemplo.com', 'uma-senha-longa');
    const { url, init, headers } = lastCall();
    expect(url).toBe('/api/v1/identity/guest-invites/accept');
    expect(init.method).toBe('POST');
    expect(headers['X-UniOver-Client']).toBe('web');
    expect(headers['Authorization']).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({
      token: 'segredo-do-convite',
      email: 'ana@exemplo.com',
      password: 'uma-senha-longa',
    });
    for (const [called] of fetchFn.mock.calls) expect(called).not.toContain('segredo');
  });

  it('asks about an invite with a public POST with the client header, the secret only in the body', async () => {
    fetchFn.mockResolvedValue(reply(200, { expiresAt: '2030-01-01T00:00:00Z' }));
    await expect(api().previewInvite('segredo')).resolves.toEqual({
      expiresAt: '2030-01-01T00:00:00Z',
    });
    const { url, init, headers } = lastCall();
    expect(url).toBe('/api/v1/identity/guest-invites/preview');
    expect(init.method).toBe('POST');
    expect(headers['X-UniOver-Client']).toBe('web');
    expect(headers['Authorization']).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({ token: 'segredo' });
  });

  it('creates an account by the link of a family with the client header, the secret only in the body', async () => {
    fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 600 }));
    await api().acceptFamilyInvite('segredo', 'Ana', 'ana@exemplo.com', 'uma-senha-longa');
    const { url, init, headers } = lastCall();
    expect(url).toBe('/api/v1/identity/household/invites/accept-new');
    expect(headers['X-UniOver-Client']).toBe('web');
    expect(headers['Authorization']).toBeUndefined();
    expect(JSON.parse(init.body as string)).toEqual({
      token: 'segredo',
      name: 'Ana',
      email: 'ana@exemplo.com',
      password: 'uma-senha-longa',
    });
  });

  describe('sign-ins and renewals of several tabs share one refresh cookie', () => {
    afterEach(() => {
      Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    });

    /** A FIFO lock like the browser's: one holder at a time, in request order. */
    function installLock() {
      let tail: Promise<unknown> = Promise.resolve();
      const request = vi.fn((_name: string, callback: () => Promise<unknown>) => {
        const run = tail.then(callback);
        tail = run.catch(() => undefined);
        return run;
      });
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
      return request;
    }

    it.each([
      ['login', () => api().login('a@b.c', 'senha')],
      ['invite accept', () => api().acceptInvite('segredo', 'a@b.c', 'senha-longa-1')],
      ['QR confirm', () => api().qrConfirm('segredo-da-consulta')],
    ])(
      '%s goes out only once no other tab is waiting on an answer that writes the cookie',
      async (_n, call) => {
        const request = installLock();
        // Another tab holds the lock: its renewal or sign-in has not been answered yet.
        let release!: () => void;
        void navigator.locks.request(
          'uniover-refresh',
          () => new Promise<void>((r) => (release = r)),
        );
        fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 600 }));

        const signingIn = call();
        await vi.waitFor(() =>
          expect(request.mock.calls.length + fetchFn.mock.calls.length).toBeGreaterThan(1),
        );
        expect(fetchFn).not.toHaveBeenCalled();
        expect(request).toHaveBeenLastCalledWith('uniover-refresh', expect.any(Function));

        release();
        await expect(signingIn).resolves.toMatchObject({ accessToken: 't' });
        expect(fetchFn).toHaveBeenCalledTimes(1);
      },
    );

    it.each([
      ['login', () => api().login('a@b.c', 'senha')],
      ['invite accept', () => api().acceptInvite('segredo', 'a@b.c', 'senha-longa-1')],
      ['QR confirm', () => api().qrConfirm('segredo-da-consulta')],
    ])('%s settles an older sign-out before the next tab gets the lock', async (_n, call) => {
      installLock();
      const mark = TestBed.inject(SignOutMark);
      mark.set();
      fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 600 }));

      const signingIn = call();
      await vi.waitFor(() => expect(fetchFn).toHaveBeenCalled());
      const seenByNextTab = navigator.locks.request('uniover-refresh', async () => mark.isSet());

      expect(await seenByNextTab).toBe(false);
      await signingIn;
    });

    it('a sign-in that opened nothing keeps the older sign-out pending', async () => {
      const mark = TestBed.inject(SignOutMark);
      mark.set();
      fetchFn.mockResolvedValueOnce(reply(401, { title: 'x' }));
      await expect(api().login('a@b.c', 'errada')).rejects.toBeInstanceOf(ApiProblem);
      fetchFn.mockResolvedValueOnce(reply(200, { status: 'expired' }));
      await api().qrConfirm('segredo-da-consulta');
      expect(mark.isSet()).toBe(true);
      mark.clear();
    });
  });
});
