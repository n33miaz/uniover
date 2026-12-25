import { TestBed } from '@angular/core/testing';
import { SignOutMark } from '../auth/sign-out-mark';
import { SessionState } from '../session/session-state';
import { EntryPreload, LOAD_HOME } from './entry-preload';
import { PendingRequests } from './pending-requests';

const ACCOUNT = '10000000-0000-4000-8000-000000000001';
const TOKEN = `x.${btoa(JSON.stringify({ sub: ACCOUNT }))}.x`;

describe('EntryPreload', () => {
  let loaded: number;

  beforeEach(() => {
    localStorage.clear();
    loaded = 0;
    TestBed.configureTestingModule({
      providers: [{ provide: LOAD_HOME, useValue: () => void loaded++ }],
    });
  });
  afterEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  async function start(address: string): Promise<void> {
    history.replaceState(null, '', address);
    TestBed.inject(EntryPreload).start();
    TestBed.inject(PendingRequests).begin();
    await settle();
  }
  async function settle(): Promise<void> {
    TestBed.tick();
    await Promise.resolve();
  }
  const session = () => TestBed.inject(SessionState);

  it('loads the first screen before the session is confirmed when the device knows the account', async () => {
    localStorage.setItem('uniover.account-id', ACCOUNT);
    await start('/');
    expect(session().status()).toBe('unknown');
    expect(loaded).toBe(1);
  });

  it('waits for the token on a device that knows nobody, and loads only once', async () => {
    await start('/');
    expect(loaded).toBe(0);
    session().setToken(TOKEN, 600);
    await settle();
    session().setToken(TOKEN, 900);
    await settle();
    expect(loaded).toBe(1);
  });

  it('loads Início as soon as the sign-in is accepted', async () => {
    localStorage.setItem('uniover.account-id', ACCOUNT);
    await start('/entrar');
    expect(loaded).toBe(0);
    session().setToken(TOKEN, 600);
    await settle();
    expect(loaded).toBe(1);
  });

  it('loads nothing at another address, nor for who has signed out', async () => {
    localStorage.setItem('uniover.account-id', ACCOUNT);
    await start('/conhecer');
    await start('/tv/');
    TestBed.inject(SignOutMark).set();
    await start('/');
    expect(loaded).toBe(0);
  });

  it('lets the request that confirms the session leave first', async () => {
    localStorage.setItem('uniover.account-id', ACCOUNT);
    TestBed.inject(EntryPreload).start();
    await settle();
    expect(loaded).toBe(0);
    TestBed.inject(PendingRequests).begin();
    await settle();
    expect(loaded).toBe(1);
  });

  it('leaves the start alone when the service worker already keeps the files', async () => {
    localStorage.setItem('uniover.account-id', ACCOUNT);
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { controller: {} },
    });
    try {
      await start('/');
      expect(loaded).toBe(0);
    } finally {
      Reflect.deleteProperty(navigator, 'serviceWorker');
    }
  });
});
