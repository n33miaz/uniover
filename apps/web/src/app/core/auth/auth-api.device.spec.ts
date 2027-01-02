import { TestBed } from '@angular/core/testing';
import { FETCH_FN } from './auth-api';
import { DEVICE_KEYS, DeviceKeys, PendingDeviceKey } from './device-keys';
import { reply, setupAuthApi } from './auth-api-test-kit';

describe('AuthApi', () => {
  const { fetchFn, api, lastCall } = setupAuthApi();

  describe('device key and recovery', () => {
    const commit = vi.fn();
    const create = vi.fn();
    const hasKey = vi.fn();
    const keys: DeviceKeys = {
      create,
      hasKey,
      publicKey: vi.fn(),
      sign: vi.fn(),
      prove: vi.fn(),
      discard: vi.fn().mockResolvedValue(undefined),
    };
    const pending = (publicKey: string): PendingDeviceKey => ({ publicKey, commit });
    const tokens = { accessToken: 't', expiresIn: 600 };

    beforeEach(() => {
      commit.mockReset().mockResolvedValue(undefined);
      create.mockReset();
      hasKey.mockReset().mockResolvedValue(true);
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          { provide: FETCH_FN, useValue: fetchFn },
          { provide: DEVICE_KEYS, useValue: keys },
        ],
      });
    });

    it.each([
      ['login', () => api().login('a@b.c', 'senha')],
      ['invite accept', () => api().acceptInvite('segredo', 'a@b.c', 'senha-longa-1')],
    ])(
      '%s sends the public key of a fresh pair and keeps the pair only after it worked',
      async (_n, call) => {
        create.mockResolvedValue(pending('chave-publica-1'));
        fetchFn.mockResolvedValue(reply(200, tokens));

        await call();

        expect(lastCall().headers['X-UniOver-Device-Key']).toBe('chave-publica-1');
        expect(commit).toHaveBeenCalledTimes(1);
      },
    );

    it('a failed sign-in does not store the pair, and the next attempt reuses the same one', async () => {
      create.mockResolvedValue(pending('chave-publica-1'));
      fetchFn.mockResolvedValueOnce(reply(401, { title: 'x' }));
      await api()
        .login('a@b.c', 'errada')
        .catch(() => undefined);
      expect(commit).not.toHaveBeenCalled();

      fetchFn.mockResolvedValueOnce(reply(200, tokens));
      await api().login('a@b.c', 'certa');

      expect(create).toHaveBeenCalledTimes(1);
      expect(lastCall().headers['X-UniOver-Device-Key']).toBe('chave-publica-1');
      expect(commit).toHaveBeenCalledTimes(1);

      // A entrada seguinte é outra sessão: outro par.
      create.mockResolvedValue(pending('chave-publica-2'));
      fetchFn.mockResolvedValueOnce(reply(200, tokens));
      await api().login('a@b.c', 'certa');
      expect(lastCall().headers['X-UniOver-Device-Key']).toBe('chave-publica-2');
    });

    it('the QR poll opens no session (no key); the confirmation keeps the pair only when it came back with a token', async () => {
      create.mockResolvedValue(pending('chave-qr'));
      fetchFn.mockResolvedValueOnce(
        reply(200, { status: 'approved', account: { displayName: 'A', email: 'a@b.c' } }),
      );
      await api().qrPoll('segredo');
      expect(lastCall().headers['X-UniOver-Device-Key']).toBeUndefined();
      expect(create).not.toHaveBeenCalled();

      fetchFn.mockResolvedValueOnce(reply(200, { status: 'expired' }));
      await api().qrConfirm('segredo');
      expect(lastCall().headers['X-UniOver-Device-Key']).toBe('chave-qr');
      expect(commit).not.toHaveBeenCalled();

      fetchFn.mockResolvedValueOnce(reply(200, { status: 'approved', ...tokens }));
      await api().qrConfirm('segredo');
      expect(create).toHaveBeenCalledTimes(1);
      expect(commit).toHaveBeenCalledTimes(1);
    });

    it('signs in with no key header when the browser cannot make one, and does not fail', async () => {
      create.mockResolvedValue(null);
      fetchFn.mockResolvedValue(reply(200, tokens));

      await expect(api().login('a@b.c', 'senha')).resolves.toEqual(tokens);

      expect(lastCall().headers['X-UniOver-Device-Key']).toBeUndefined();
    });

    it('a storage failure after a good sign-in does not undo the sign-in', async () => {
      create.mockResolvedValue(pending('chave'));
      commit.mockRejectedValue(new Error('quota'));
      fetchFn.mockResolvedValue(reply(200, tokens));

      await expect(api().login('a@b.c', 'senha')).resolves.toEqual(tokens);
    });

    it('the plain refresh of a device that has a key carries no new key and no proof', async () => {
      fetchFn.mockResolvedValue(reply(200, tokens));

      await api().refresh();

      const { headers } = lastCall();
      expect(headers['X-UniOver-Device-Key']).toBeUndefined();
      expect(headers['X-UniOver-Recovery-Challenge']).toBeUndefined();
      expect(headers['X-UniOver-Recovery-Proof']).toBeUndefined();
      expect(create).not.toHaveBeenCalled();
    });

    it('the recovering refresh carries the challenge and the proof', async () => {
      fetchFn.mockResolvedValue(reply(200, tokens));

      await api().refresh({ challenge: 'id.nonce', proof: 'assinatura' });

      const { url, headers } = lastCall();
      expect(url).toBe('/api/v1/identity/auth/refresh');
      expect(headers['X-UniOver-Recovery-Challenge']).toBe('id.nonce');
      expect(headers['X-UniOver-Recovery-Proof']).toBe('assinatura');
      expect(headers['X-UniOver-Client']).toBe('web');
    });

    it.each([
      ['refresh', () => api().refresh()],
      ['challenge', () => api().refreshChallenge()],
    ])(
      'a 401 the API did not write (a proxy, a captive portal) is no answer: %s',
      async (_, call) => {
        const page = { status: 401, headers: { 'Content-Type': 'text/html' } };
        fetchFn.mockResolvedValue(new Response('<html></html>', page));
        await expect(call()).rejects.toMatchObject({ status: 0 });

        const refusal = { status: 401, headers: { 'Content-Type': 'application/problem+json' } };
        fetchFn.mockResolvedValue(new Response('{}', refusal));
        await expect(call()).rejects.toMatchObject({ status: 401 });
      },
    );

    it('asks for the challenge with a POST that has the client header and no body', async () => {
      fetchFn.mockResolvedValue(
        reply(200, { challenge: 'id.nonce', familyId: 'f', expiresIn: 120 }),
      );

      await expect(api().refreshChallenge()).resolves.toEqual({
        challenge: 'id.nonce',
        familyId: 'f',
        expiresIn: 120,
      });

      const { url, init, headers } = lastCall();
      expect(url).toBe('/api/v1/identity/auth/refresh/challenge');
      expect(init.method).toBe('POST');
      expect(init.body).toBeUndefined();
      expect(headers['X-UniOver-Client']).toBe('web');
    });
  });

  describe('device and installed app, reported to the API', () => {
    const IPHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    afterEach(() => vi.unstubAllGlobals());

    function fakeWindow(userAgent: string, standalone?: boolean): void {
      // `window` itself cannot be redefined in the `vmThreads` pool: stub only what the app reads from it.
      vi.stubGlobal('navigator', { userAgent, standalone, maxTouchPoints: 5, platform: 'iPhone' });
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
    }

    it('the refresh and the login carry the device and whether the app is installed', async () => {
      fetchFn.mockResolvedValue(reply(200, { accessToken: 't', expiresIn: 1 }));
      fakeWindow(IPHONE, true);

      await api().refresh();
      expect(lastCall().headers['X-UniOver-Client-Env']).toBe('iphone;standalone');
      await api().login('a@b.c', 'senha');
      expect(lastCall().headers['X-UniOver-Client-Env']).toBe('iphone;standalone');
    });

    it('says "browser" for a Safari tab', async () => {
      fetchFn.mockImplementation(async () => reply(200, { accessToken: 't', expiresIn: 1 }));
      fakeWindow(IPHONE, false);

      await api().refresh();

      expect(lastCall().headers['X-UniOver-Client-Env']).toBe('iphone;browser');
    });

    it('reads the window at the time of each call (installing between two renewals shows up)', async () => {
      fetchFn.mockImplementation(async () => reply(200, { accessToken: 't', expiresIn: 1 }));
      fakeWindow(IPHONE, false);
      await api().refresh();
      fakeWindow(IPHONE, true);
      await api().refresh();

      expect(lastCall().headers['X-UniOver-Client-Env']).toBe('iphone;standalone');
    });

    it('does not tell the device on reads, only on the entries that open or renew a session', async () => {
      fetchFn.mockResolvedValue(reply(200, { id: 'u1' }));
      fakeWindow(IPHONE, true);

      await api().me('jwt');

      expect(lastCall().headers['X-UniOver-Client-Env']).toBeUndefined();
    });
  });
});
