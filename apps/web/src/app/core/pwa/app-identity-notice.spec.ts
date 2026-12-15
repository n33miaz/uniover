import { TestBed } from '@angular/core/testing';
import { APP_IDENTITIES } from './app-identity';
import {
  APP_IDENTITY_MENU_MIN_CHROME,
  APP_IDENTITY_SEEN_PREFIX,
  AppIdentityNotice,
  identityNoticeFor,
  launchedAppOf,
} from './app-identity-notice';

const ANDROID_150 =
  'Mozilla/5.0 (Linux; Android 14; SM-S711B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';
const ANDROID_143 = ANDROID_150.replace('Chrome/150', 'Chrome/143');
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';

describe('identityNoticeFor', () => {
  const base = {
    standalone: true,
    platform: 'android' as const,
    chromeMajor: 150,
    minChrome: 144,
    current: 'novo',
    seen: 'antigo',
  };

  it('shows the Android card when the installed app changed name or icon on Chrome with the menu item', () => {
    expect(identityNoticeFor(base)).toBe('android');
    expect(identityNoticeFor({ ...base, chromeMajor: 144 })).toBe('android');
  });

  it('shows the iPhone card when the installed app changed', () => {
    expect(identityNoticeFor({ ...base, platform: 'ios', chromeMajor: null })).toBe('ios');
  });

  it('stays quiet when the browser asks by itself (older Chrome), on a computer, in a tab, unchanged or first seen', () => {
    expect(identityNoticeFor({ ...base, chromeMajor: 143 })).toBeNull();
    expect(identityNoticeFor({ ...base, platform: 'other' })).toBeNull();
    expect(identityNoticeFor({ ...base, standalone: false })).toBeNull();
    expect(identityNoticeFor({ ...base, seen: 'novo' })).toBeNull();
    expect(identityNoticeFor({ ...base, seen: null })).toBeNull();
  });
});

describe('launchedAppOf', () => {
  it('reads the app of the start_url, only on that app start screen', () => {
    expect(launchedAppOf('https://x.test/?uniover_app=root')).toBe('root');
    expect(launchedAppOf('https://x.test/pc/?uniover_app=pc')).toBe('pc');
    expect(launchedAppOf('https://x.test/treino?uniover_app=treino')).toBe('treino');
    expect(launchedAppOf('https://x.test/?uniover_app=pc')).toBeNull();
    expect(launchedAppOf('https://x.test/tv/controle?uniover_app=tv')).toBeNull();
    expect(launchedAppOf('https://x.test/pc/?uniover_app=outro')).toBeNull();
    expect(launchedAppOf('https://x.test/pc/')).toBeNull();
  });
});

describe('AppIdentityNotice', () => {
  let userAgent: string;
  let standalone: boolean;

  beforeEach(() => {
    userAgent = ANDROID_150;
    standalone = true;
    vi.spyOn(navigator, 'userAgent', 'get').mockImplementation(() => userAgent);
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({ matches: standalone && query === '(display-mode: standalone)' }),
      configurable: true,
    });
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, '', '/');
    Reflect.deleteProperty(window, 'matchMedia');
    vi.restoreAllMocks();
  });

  function open(url: string, providers: unknown[] = []) {
    history.replaceState(null, '', url);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: providers as never[] });
    const notice = TestBed.inject(AppIdentityNotice);
    notice.start();
    return notice;
  }

  const seenKey = (app: string) => `${APP_IDENTITY_SEEN_PREFIX}${app}`;

  it('never shows on a new install: the first launch only records the identity', () => {
    const notice = open('/pc/?uniover_app=pc');
    expect(notice.pending()).toBeNull();
    expect(localStorage.getItem(seenKey('pc'))).toBe(APP_IDENTITIES.pc.identity);
  });

  it('shows once after the installed app changed name or icon, and not again after dismissing', () => {
    localStorage.setItem(seenKey('pc'), 'identidade-antiga');
    const notice = open('/pc/?uniover_app=pc');
    expect(notice.pending()).toBe('android');

    notice.dismiss();
    expect(notice.pending()).toBeNull();
    expect(localStorage.getItem(seenKey('pc'))).toBe(APP_IDENTITIES.pc.identity);

    expect(open('/pc/?uniover_app=pc').pending()).toBeNull();
  });

  it('keeps one record per app: a change seen in one app does not hide the card of another', () => {
    localStorage.setItem(seenKey('pc'), 'antiga');
    localStorage.setItem(seenKey('tv'), 'antiga');
    open('/pc/?uniover_app=pc').dismiss();
    expect(open('/tv/?uniover_app=tv').pending()).toBe('android');
    expect(localStorage.getItem(seenKey('tv'))).toBe('antiga');
  });

  it('remembers the app of the window across reloads (the address loses the launch parameter)', () => {
    localStorage.setItem(seenKey('treino'), 'antiga');
    open('/treino/?uniover_app=treino');
    expect(open('/treino/sessao').pending()).toBe('android');
  });

  it('explains removing and adding again on iPhone', () => {
    userAgent = IPHONE;
    localStorage.setItem(seenKey('root'), 'antiga');
    expect(open('/?uniover_app=root').pending()).toBe('ios');
  });

  it('never shows in a browser tab, and the tab records nothing', () => {
    standalone = false;
    localStorage.setItem(seenKey('pc'), 'antiga');
    expect(open('/pc/?uniover_app=pc').pending()).toBeNull();
    expect(localStorage.getItem(seenKey('pc'))).toBe('antiga');
  });

  it('stays quiet without knowing which app opened the window', () => {
    localStorage.setItem(seenKey('root'), 'antiga');
    expect(open('/ajustes').pending()).toBeNull();
    expect(localStorage.getItem(seenKey('root'))).toBe('antiga');
  });

  it('leaves it to the browser where it asks by itself, and on a computer, recording the new identity', () => {
    userAgent = ANDROID_143;
    localStorage.setItem(seenKey('pc'), 'antiga');
    expect(open('/pc/?uniover_app=pc').pending()).toBeNull();
    expect(localStorage.getItem(seenKey('pc'))).toBe(APP_IDENTITIES.pc.identity);

    userAgent = DESKTOP;
    localStorage.setItem(seenKey('tv'), 'antiga');
    expect(open('/tv/?uniover_app=tv').pending()).toBeNull();
  });

  it('takes the Chrome version where the menu item starts as a parameter', () => {
    userAgent = ANDROID_143;
    localStorage.setItem(seenKey('pc'), 'antiga');
    const notice = open('/pc/?uniover_app=pc', [
      { provide: APP_IDENTITY_MENU_MIN_CHROME, useValue: 140 },
    ]);
    expect(notice.pending()).toBe('android');
  });

  it('never throws without storage', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('bloqueado');
    });
    expect(open('/pc/?uniover_app=pc').pending()).toBeNull();
  });
});
