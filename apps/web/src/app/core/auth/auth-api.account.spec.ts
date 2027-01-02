import { reply, setupAuthApi } from './auth-api-test-kit';

describe('AuthApi', () => {
  const { fetchFn, api, lastCall } = setupAuthApi();

  it('authenticated calls carry the Bearer token; the token never appears in a URL', async () => {
    fetchFn.mockResolvedValue(reply(200, []));
    await api().passkeys('jwt-secreto');
    expect(lastCall().headers['Authorization']).toBe('Bearer jwt-secreto');
    for (const [url] of fetchFn.mock.calls) expect(url).not.toContain('jwt-secreto');
  });

  it('uses the correct account paths for listing and revoking sessions', async () => {
    fetchFn.mockResolvedValue(reply(200, []));
    await api().sessions('jwt');
    expect([lastCall().init.method, lastCall().url]).toEqual(['GET', '/api/v1/identity/sessions']);
    await api().sessions('jwt', 'guest id');
    expect(lastCall().url).toBe('/api/v1/identity/guests/guest%20id/sessions');

    fetchFn.mockResolvedValue(new Response(null, { status: 204 }));
    await api().revokeSession('jwt', 'session id');
    expect([lastCall().init.method, lastCall().url]).toEqual([
      'POST',
      '/api/v1/identity/sessions/session%20id/revoke',
    ]);
    await api().revokeSession('jwt', 'session id', 'guest id');
    expect(lastCall().url).toBe('/api/v1/identity/guests/guest%20id/sessions/session%20id/revoke');
    await api().revokeOtherSessions('jwt');
    expect(lastCall().url).toBe('/api/v1/identity/sessions/others/revoke');
    expect(lastCall().headers['Authorization']).toBe('Bearer jwt');
  });

  it('uses the verbs and paths of the passkey and step-up endpoints', async () => {
    fetchFn.mockResolvedValue(reply(200, {}));
    await api().renamePasskey('t', 'id-1', 'Novo');
    expect([lastCall().init.method, lastCall().url]).toEqual([
      'PATCH',
      '/api/v1/identity/passkeys/id-1',
    ]);
    fetchFn.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(api().removePasskey('t', 'id-1')).resolves.toBeUndefined();
    expect([lastCall().init.method, lastCall().url]).toEqual([
      'DELETE',
      '/api/v1/identity/passkeys/id-1',
    ]);
    fetchFn.mockResolvedValue(reply(200, { challengeId: 'c', options: {} }));
    await api().registrationOptions('t', 'senha');
    expect(lastCall().url).toBe('/api/v1/identity/passkeys/registration/options');
    await api().stepUpOptions('t', 'identity.passkey-remove');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      action: 'identity.passkey-remove',
    });
    await api().stepUpOptions('t', 'devices.pc-prelogon', 's1');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({
      action: 'devices.pc-prelogon',
      target: 's1',
    });
    await api().stepUpComplete('t', 'c', { id: 'x' });
    expect(lastCall().url).toBe('/api/v1/identity/step-up/complete');
    fetchFn.mockResolvedValue(reply(201, { id: 'p' }));
    await api().registrationComplete('t', 'c', null, { id: 'x' });
    expect(lastCall().url).toBe('/api/v1/identity/passkeys/registration/complete');
  });

  it('the guest confirms an action with the password, sent in the body with the bearer token', async () => {
    fetchFn.mockResolvedValue(reply(200, { action: 'devices.pair-self', expiresAt: 'x' }));
    await api().stepUpWithPassword('t', 'devices.pair-self', 'minha-senha');
    const { url, init, headers } = lastCall();
    expect(url).toBe('/api/v1/identity/step-up/password');
    expect(init.method).toBe('POST');
    expect(headers['Authorization']).toBe('Bearer t');
    expect(JSON.parse(init.body as string)).toEqual({
      action: 'devices.pair-self',
      password: 'minha-senha',
    });
  });

  it('uses the verbs and paths of the invite and guest endpoints, all with the Bearer token', async () => {
    fetchFn.mockResolvedValue(reply(200, []));
    await api().guestInvites('jwt');
    expect([lastCall().init.method, lastCall().url]).toEqual([
      'GET',
      '/api/v1/identity/guest-invites',
    ]);
    await api().guests('jwt');
    expect([lastCall().init.method, lastCall().url]).toEqual(['GET', '/api/v1/identity/guests']);
    fetchFn.mockResolvedValue(
      reply(200, { id: 'i', displayName: 'Ana', token: 'x', expiresAt: '' }),
    );
    await api().createGuestInvite('jwt', 'Ana');
    expect([lastCall().init.method, lastCall().url]).toEqual([
      'POST',
      '/api/v1/identity/guest-invites',
    ]);
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ displayName: 'Ana' });
    fetchFn.mockResolvedValue(new Response(null, { status: 204 }));
    await api().revokeGuestInvite('jwt', 'i-1');
    expect(lastCall().url).toBe('/api/v1/identity/guest-invites/i-1/revoke');
    await api().revokeGuest('jwt', 'g-1');
    expect([lastCall().init.method, lastCall().url]).toEqual([
      'POST',
      '/api/v1/identity/guests/g-1/revoke',
    ]);
    expect(lastCall().headers['Authorization']).toBe('Bearer jwt');
  });

  it('updating the profile is a PATCH on /me with the Bearer token and only the name in the body', async () => {
    fetchFn.mockResolvedValue(
      reply(200, {
        id: 'u1',
        email: 'a@b.c',
        displayName: 'Ana',
        role: 'owner',
        displayNameConfirmed: true,
        permissions: [],
      }),
    );
    await expect(api().updateMe('jwt', 'Ana')).resolves.toMatchObject({
      displayName: 'Ana',
      displayNameConfirmed: true,
    });
    expect([lastCall().init.method, lastCall().url]).toEqual(['PATCH', '/api/v1/identity/me']);
    expect(lastCall().headers['Authorization']).toBe('Bearer jwt');
    expect(JSON.parse(lastCall().init.body as string)).toEqual({ displayName: 'Ana' });
    // Não é rota de autenticação: sem o cabeçalho do cliente (só os POST de /auth/* o levam).
    expect(lastCall().headers['X-UniOver-Client']).toBeUndefined();
  });
});
