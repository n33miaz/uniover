import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { FETCH_FN } from './auth-api';
import { AUTH_CONFIG, AuthService } from './auth.service';
import { DEVICE_KEYS, DeviceKeyStore, StoredDeviceKey, WebCryptoDeviceKeys } from './device-keys';
import { SignOutMark } from './sign-out-mark';

@Component({ template: '' })
class Blank {}

interface Session {
  readonly account: string;
  key: string | null;
  /** The live cookie; the ones before it only ask for the proof. */
  live: string;
  ended: boolean;
}

type Answer = Response | 'lost' | null;

const REFRESH = '/auth/refresh';
const CHALLENGE = '/auth/refresh/challenge';
const DEVICE_CHALLENGE = '/auth/refresh/device/challenge';
const DEVICE = '/auth/refresh/device';
const LOGOUT = '/auth/logout';

function reply(status: number, body: unknown = {}): Response {
  const type = status < 400 ? 'application/json' : 'application/problem+json';
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': type },
  });
}

const refused = (status: number, kind = '') => reply(status, { type: `https://x/${kind}`, status });

function bytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

/** The API and the cookie jar of the browser, at the network boundary: everything of the app above it is the real thing. */
class FakeServer {
  readonly sessions: Session[] = [];
  readonly calls: { path: string; headers: Record<string, string> }[] = [];
  readonly challenges = new Map<string, string>();
  cookie: string | null = null;
  /** Answers a path in the place of the API (or loses the answer), while it returns something. */
  override: (path: string) => Answer | Promise<Answer> = () => null;
  private count = 0;

  paths(): string[] {
    return this.calls.map((call) => call.path).filter((path) => path !== '/me');
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const path = String(input).replace('/api/v1/identity', '');
    const headers = init?.headers as Record<string, string>;
    this.calls.push({ path, headers });
    const instead = await this.override(path);
    if (instead === 'lost') throw new TypeError('network');
    return instead ?? this.answer(path, headers, init?.body as string | undefined);
  };

  private open(session: Session, accepted = false): Response {
    session.live = this.cookie = `cookie-${++this.count}`;
    const accessToken = `${this.sessions.indexOf(session)}.${this.count}`;
    return reply(200, { accessToken, expiresIn: 600, deviceKeyAccepted: accepted });
  }

  private async answer(
    path: string,
    headers: Record<string, string>,
    body?: string,
  ): Promise<Response> {
    const key = headers['X-UniOver-Device-Key'] ?? null;
    const bearer = this.sessions[Number(headers['Authorization']?.split(/[ .]/)[1])];
    if (path === '/auth/login') {
      const session = { account: JSON.parse(body!).email, key, live: '', ended: false };
      this.sessions.push(session);
      return this.open(session);
    }
    if (path === '/me') return reply(200, { id: bearer.account, email: bearer.account });
    if (path === LOGOUT) {
      if (!bearer || bearer.ended) return refused(401);
      bearer.ended = true;
      this.cookie = null;
      return reply(204);
    }
    if (path === DEVICE_CHALLENGE) {
      const challenge = `id${++this.count}.nonce`;
      this.challenges.set(challenge, key!);
      return reply(200, { challenge, expiresIn: 120 });
    }
    if (path === DEVICE) {
      const session = this.sessions.filter((s) => s.key === key && !s.ended).at(-1);
      return session && (await this.proved(key!, headers)) ? this.open(session) : refused(401);
    }
    const [index, session] = this.byCookie();
    if (!session || session.ended) return refused(401);
    if (index < Number(session.live.split('-')[1])) return refused(409, 'refresh-conflict');
    if (path === CHALLENGE) return reply(200, { challenge: null, familyId: null, expiresIn: 0 });
    const accepted = session.key === null && key !== null;
    if (accepted) session.key = key;
    return this.open(session, accepted);
  }

  private byCookie(): [number, Session | undefined] {
    const index = Number(this.cookie?.split('-')[1] ?? NaN);
    return [index, this.sessions.find((s) => Number(s.live.split('-')[1]) >= index)];
  }

  private async proved(key: string, headers: Record<string, string>): Promise<boolean> {
    const challenge = headers['X-UniOver-Recovery-Challenge'];
    if (this.challenges.get(challenge) !== key) return false;
    this.challenges.delete(challenge);
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
    return crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      await crypto.subtle.importKey('spki', bytes(key), algorithm, false, ['verify']),
      bytes(headers['X-UniOver-Recovery-Proof']),
      new TextEncoder().encode(`uniover-device-refresh|v1|${key}|${challenge.replace('.', '|')}`),
    );
  }
}

/** The storage of the device: it outlives the page, and each half can fail by itself. */
class DeviceStore implements DeviceKeyStore {
  stored: StoredDeviceKey | null = null;
  failRead = false;
  failWrite = false;

  read(): Promise<StoredDeviceKey | null> {
    return this.failRead ? Promise.reject(new Error('server lost')) : Promise.resolve(this.stored);
  }

  write(key: StoredDeviceKey | null, wanted?: () => boolean): Promise<void> {
    if (this.failWrite) return Promise.reject(new Error('quota'));
    if (wanted?.() !== false) this.stored = key;
    return Promise.resolve();
  }
}

describe('AuthService with the key of the device', () => {
  let server: FakeServer;
  let store: DeviceStore;

  beforeEach(() => {
    localStorage.clear();
    server = new FakeServer();
    store = new DeviceStore();
    openPage();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true });
    localStorage.clear();
  });

  /** A new page: memory starts over, the storage and the cookies stay. */
  function openPage() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '**', component: Blank }]),
        { provide: FETCH_FN, useValue: server.fetch },
        { provide: DEVICE_KEYS, useValue: new WebCryptoDeviceKeys(store) },
        {
          provide: AUTH_CONFIG,
          useValue: {
            initTimeoutMs: 3_000,
            renewWaitMs: 3_000,
            logoutWaitMs: 3_000,
            conflictRetryMs: 0,
            lostResponseRetryMs: 60_000,
            pendingRetryMs: 60_000,
            renewAtRatio: 0.8,
            minLeadMs: 60_000,
            userMaxAgeMs: 30_000,
            userMinGapMs: 5_000,
          },
        },
      ],
    });
  }

  const auth = () => TestBed.inject(AuthService);
  const mark = () => TestBed.inject(SignOutMark);

  async function reopen() {
    openPage();
    server.calls.length = 0;
    await auth().init();
  }

  async function signIn(account = 'a') {
    await auth().login(account, 'x');
    server.calls.length = 0;
  }

  /** An old cookie: the browser closed before it wrote the newer ones. */
  async function rotateTwiceAndKeepTheOldCookie() {
    const old = server.cookie;
    localStorage.removeItem('uniover.refresh-in-flight');
    await auth().renew();
    localStorage.removeItem('uniover.refresh-in-flight');
    await auth().renew();
    localStorage.removeItem('uniover.refresh-in-flight');
    server.cookie = old;
  }

  describe('before a refusal ends the session', () => {
    it.each([
      ['gone', null],
      ['unknown to the server', 'cookie-x'],
    ])('proves the key once when the cookie is %s, and stays signed in', async (_, cookie) => {
      await signIn();
      server.cookie = cookie;

      await reopen();

      expect(auth().status()).toBe('authenticated');
      expect(auth().user()?.id).toBe('a');
      expect(server.paths().slice(-2)).toEqual([DEVICE_CHALLENGE, DEVICE]);
      expect(server.sessions).toHaveLength(1);
      expect(server.sessions[0].live).toBe(server.cookie);
    });

    it('proves the key when a 409 repeats', async () => {
      await signIn();
      await rotateTwiceAndKeepTheOldCookie();

      await reopen();

      expect(auth().status()).toBe('authenticated');
      expect(server.paths()).toEqual([REFRESH, CHALLENGE, DEVICE_CHALLENGE, DEVICE]);
    });

    it('asks nothing more than today for a visitor who never signed in', async () => {
      await reopen();

      expect(auth().status()).toBe('anonymous');
      expect(server.paths()).toEqual([REFRESH]);
      expect(store.stored).toBeNull();
    });

    it('ends the session after one refused proof, and the pair leaves the device', async () => {
      await signIn();
      server.sessions[0].ended = true;

      await reopen();

      expect(auth().status()).toBe('anonymous');
      expect(server.paths().filter((path) => path === DEVICE)).toHaveLength(1);
      expect(store.stored).toBeNull();

      await reopen();
      expect(server.paths()).toEqual([REFRESH]);
    });

    it('does not try the key when the account is paused', async () => {
      await signIn();
      server.override = (path) =>
        path === REFRESH || path === CHALLENGE ? refused(401, 'guest-paused') : null;

      await reopen();

      expect(auth().status()).toBe('anonymous');
      expect(server.paths()).not.toContain(DEVICE_CHALLENGE);
    });

    it.each<[string, string, () => Answer]>([
      ['no network on the challenge', DEVICE_CHALLENGE, () => 'lost'],
      ['no network on the proof', DEVICE, () => 'lost'],
      ['429', DEVICE_CHALLENGE, () => refused(429, 'rate-limited')],
      ['503', DEVICE, () => refused(503)],
      ['409', DEVICE, () => refused(409, 'refresh-conflict')],
    ])(
      'keeps the session waiting with %s, and starts by the proof next time',
      async (_, at, by) => {
        await signIn();
        await rotateTwiceAndKeepTheOldCookie();
        server.override = (path) => (path === at ? by() : null);
        await reopen();
        expect(auth().status()).toBe('pending');
        expect(store.stored).not.toBeNull();

        server.override = () => null;
        await reopen();

        expect(auth().status()).toBe('authenticated');
        // The old cookie is not shown again: each time spends one of the requests the server allows.
        expect(server.paths()).toEqual([DEVICE_CHALLENGE, DEVICE]);
      },
    );

    it('never reads a storage that failed as a device without a key', async () => {
      await signIn();
      server.cookie = null;
      store.failRead = true;
      await reopen();
      expect(auth().status()).toBe('pending');

      store.failRead = false;
      await reopen();
      expect(auth().status()).toBe('authenticated');
    });

    it('still takes a visitor whose browser has no storage to the sign-in page', async () => {
      store.failRead = true;
      await reopen();
      expect(auth().status()).toBe('anonymous');
    });

    it('proves the key under the lock between tabs', async () => {
      await signIn();
      server.cookie = null;
      let held = false;
      const request = async (_name: string, run: () => Promise<unknown>) => {
        held = true;
        return run().finally(() => (held = false));
      };
      Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true });
      const inside: boolean[] = [];
      server.override = (path) => {
        if (path.startsWith(DEVICE)) inside.push(held);
        return null;
      };

      await reopen();

      expect(inside).toEqual([true, true]);
    });
  });

  describe('a session without a key', () => {
    beforeEach(async () => {
      await signIn();
      server.sessions[0].key = null;
      store.stored = null;
      localStorage.removeItem('uniover.device-key');
    });

    it('gets one in an ordinary refresh, and then survives without the cookie', async () => {
      await reopen();
      expect(store.stored?.spki).toBe(server.sessions[0].key);
      expect(store.stored).not.toBeNull();

      server.cookie = null;
      await reopen();
      expect(auth().status()).toBe('authenticated');
    });

    it('stores nothing when the server does not accept the key', async () => {
      server.sessions[0].key = 'another';
      await reopen();
      expect(auth().status()).toBe('authenticated');
      expect(store.stored).toBeNull();
    });

    it('sends no new key from a device that has one', async () => {
      await reopen();
      const pair = store.stored;
      await reopen();
      const sent = server.calls.filter((c) => c.path === REFRESH);
      expect(sent.map((c) => c.headers['X-UniOver-Device-Key'])).toEqual([undefined]);
      expect(store.stored).toBe(pair);
    });
  });

  describe('signing out stays final', () => {
    /** Leaves without the server knowing. */
    async function leaveUnconfirmed() {
      await signIn();
      server.override = (path) => (path === LOGOUT ? 'lost' : null);
      expect(await auth().logout()).toBe(false);
    }

    it('(a) with a sign-out not confirmed, the proof only ends the session on the server', async () => {
      await leaveUnconfirmed();
      server.cookie = null;
      server.override = () => null;

      await reopen();
      expect(await auth().finishSignOut()).toBe(true);

      expect(auth().status()).toBe('anonymous');
      expect(server.paths().slice(-2)).toEqual([DEVICE, LOGOUT]);
      expect(server.calls.map((c) => c.path)).not.toContain('/me');
      expect(server.sessions[0].ended).toBe(true);
      expect(mark().isSet()).toBe(false);
      expect(store.stored).toBeNull();
    });

    it('(a) a proof whose sign-out is lost again still opens nothing', async () => {
      await leaveUnconfirmed();
      server.cookie = null;

      await reopen();
      expect(await auth().finishSignOut()).toBe(false);
      expect(await auth().renew()).toBe('unauthenticated');

      expect(auth().status()).toBe('anonymous');
      expect(mark().isSet()).toBe(true);
    });

    it('(a) a proof in flight when another tab leaves opens nothing', async () => {
      await signIn();
      server.cookie = null;
      server.override = (path) => {
        if (path === DEVICE) localStorage.setItem('uniover.sign-out-pending', '1');
        return null;
      };

      await reopen();
      server.override = () => null;
      await auth().finishSignOut();

      expect(auth().status()).toBe('anonymous');
      expect(server.sessions[0].ended).toBe(true);
    });

    it('(b) a confirmed sign-out takes the pair from the device', async () => {
      await signIn();
      expect(store.stored).not.toBeNull();
      expect(await auth().logout()).toBe(true);
      expect(store.stored).toBeNull();
    });

    it('(b) the pair proves nothing more even when the storage does not let it go', async () => {
      await signIn();
      store.failWrite = true;
      expect(await auth().logout()).toBe(true);
      expect(store.stored).not.toBeNull();
      // Even if the server had not ended it.
      server.sessions[0].ended = false;

      await reopen();

      expect(auth().status()).toBe('anonymous');
      expect(server.paths()).toEqual([REFRESH]);
    });

    it.each([false, true])(
      '(c) another account replaces the pair, also when storing it fails (%s)',
      async (failWrite) => {
        await signIn('a');
        const former = store.stored!.spki;
        store.failWrite = failWrite;
        await signIn('b');
        server.cookie = null;

        await reopen();

        expect(auth().user()?.id).not.toBe('a');
        expect(auth().status()).toBe(failWrite ? 'anonymous' : 'authenticated');
        const used = server.calls.map((c) => c.headers['X-UniOver-Device-Key']);
        expect(used).not.toContain(former);
      },
    );

    it('(c) a sign-in whose answer was lost never shares its pair with the next one', async () => {
      server.override = () => 'lost';
      await auth()
        .login('a', 'x')
        .catch(() => undefined);
      const [first] = server.calls;
      server.override = () => null;
      await auth().login('b', 'x');
      const second = server.calls.find((c, i) => i > 0 && c.path === '/auth/login')!;
      expect(second.headers['X-UniOver-Device-Key']).not.toBe(
        first.headers['X-UniOver-Device-Key'],
      );
    });

    it('(d) leaving with the cookie already lost still ends the session on the server', async () => {
      await signIn();
      server.cookie = null;
      server.override = () => 'lost';
      await reopen();
      expect(auth().status()).toBe('pending');

      server.override = () => null;
      expect(await auth().logout()).toBe(true);

      expect(server.sessions[0].ended).toBe(true);
      expect(auth().status()).toBe('anonymous');
      expect(store.stored).toBeNull();
    });
  });
});
