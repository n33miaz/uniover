import { TestBed } from '@angular/core/testing';
import { AppIdentityNotice } from './app-identity-notice';
import { APP_REVISION } from './app-revision';
import { InstallPromptCapture } from './install-prompt-capture';
import { LAST_OLD_NAME_BUILD, OutdatedInstall } from './outdated-install';
import { OutdatedInstallScreen } from './outdated-install-screen';

const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const DESKTOP =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const SHELL = `${ANDROID.replace('Pixel 7', 'Pixel 7; wv')} UniOverApp/0.89.3`;
const APK = 'https://example.com/instalar/uniover.apk';
const OLD = '/?uniover_app=root';
const CURRENT = `${OLD}&uniover_rev=${APP_REVISION}`;

describe('OutdatedInstall', () => {
  let userAgent: string;
  let standalone: boolean;
  let online: boolean;
  let site: Record<string, unknown>;

  beforeEach(() => {
    userAgent = ANDROID;
    standalone = true;
    online = true;
    site = {
      '/app-shell.json': {
        outdatedLock: true,
        android: { latest: '1.0.0', minimum: '0.0.0', url: APK },
      },
      '/instalar/app.json': { android: { build: LAST_OLD_NAME_BUILD + 1 } },
      '/manifest.webmanifest': {
        name: 'UniOver',
        start_url: `/?uniover_app=root&uniover_rev=${APP_REVISION}`,
      },
    };
    vi.spyOn(navigator, 'userAgent', 'get').mockImplementation(() => userAgent);
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    Object.defineProperty(window, 'matchMedia', {
      value: (query: string) => ({ matches: standalone && query === '(display-mode: standalone)' }),
      configurable: true,
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (address: string) => {
        const [path, query] = address.split('?');
        // Without the query the service worker would answer with its own copy.
        if (query !== 'fresh' || !(path in site)) return new Response('', { status: 404 });
        return new Response(JSON.stringify(site[path]));
      }),
    );
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
    sessionStorage.clear();
    history.replaceState(null, '', '/');
    for (const name of ['matchMedia', 'onbeforeinstallprompt', 'onappinstalled']) {
      Reflect.deleteProperty(window, name);
    }
    Reflect.deleteProperty(navigator, 'userAgentData');
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function open(url: string) {
    history.replaceState(null, '', url);
    TestBed.inject(InstallPromptCapture).start();
    TestBed.inject(AppIdentityNotice).start();
    const lock = TestBed.inject(OutdatedInstall);
    await lock.start();
    return lock;
  }
  /** Another window of the same browser: the storage of the window starts empty, the one of the device stays. */
  async function openAnother(url: string, inTab = false) {
    TestBed.resetTestingModule();
    sessionStorage.clear();
    standalone = !inTab;
    return (await open(url)).shown();
  }
  function browser(brand = 'Google Chrome', events = ['onbeforeinstallprompt', 'onappinstalled']) {
    for (const name of events) {
      Object.defineProperty(window, name, { value: null, configurable: true });
    }
    Object.defineProperty(navigator, 'userAgentData', {
      value: {
        brands: [
          { brand: 'Chromium', version: '150' },
          { brand, version: '150' },
        ],
      },
      configurable: true,
    });
  }
  const signal = (type: 'beforeinstallprompt' | 'appinstalled') =>
    window.dispatchEvent(new Event(type, { cancelable: true }));
  function native(info: () => Promise<object>) {
    userAgent = SHELL;
    vi.stubGlobal('Capacitor', { Plugins: { UniOverTv: { info } } });
  }
  async function screen() {
    const fixture = TestBed.createComponent(OutdatedInstallScreen);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    return {
      fixture,
      dialog: el.querySelector('dialog'),
      text: (el.textContent ?? '').replace(/\s+/g, ' '),
      buttons: [...el.querySelectorAll('a, button')] as HTMLAnchorElement[],
    };
  }

  it('covers an old web installation on Android with the way to the page that replaces it', async () => {
    const lock = await open(OLD);
    expect(lock.shown()).toEqual({ kind: 'android' });
    expect(TestBed.inject(AppIdentityNotice).locked()).toBe(true);

    const { dialog, text, buttons } = await screen();
    expect(dialog?.open).toBe(true);
    expect(text).toContain('nome e ícone novos');
    expect(text).toContain('desinstale o UniOver antigo');
    expect(text).toContain('toque e segure o ícone antigo');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('href')).toBe('/instalar?trocar');
  });

  it.each<[string, unknown]>([
    ['without the switch of the iPhone', undefined],
    ['with the switch of the iPhone off', false],
    ['with a switch of the iPhone that is not true', 'true'],
  ])('leaves an old installation on an iPhone open %s', async (_name, outdatedLockIos) => {
    userAgent = IPHONE;
    site['/app-shell.json'] = { outdatedLock: true, outdatedLockIos };
    expect((await open(OLD)).shown()).toBeNull();
    expect(TestBed.inject(AppIdentityNotice).locked()).toBe(false);
    expect((await screen()).dialog).toBeNull();
  });

  it('keeps the switch of everybody above the one of the iPhone', async () => {
    userAgent = IPHONE;
    site['/app-shell.json'] = { outdatedLock: false, outdatedLockIos: true };
    expect((await open(OLD)).shown()).toBeNull();
  });

  it('sends an iPhone to the installation page in Safari once the site asks for it', async () => {
    userAgent = IPHONE;
    site['/app-shell.json'] = { outdatedLockIos: true };
    expect((await open(OLD)).shown()).toEqual({ kind: 'ios' });
    const { text, buttons } = await screen();
    expect(text).toContain('Remover App');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('href')).toMatch(/^x-safari-https?:\/\/[^/]+\/instalar$/);
  });

  it('sends a computer to the installation page in the browser', async () => {
    userAgent = DESKTOP;
    expect((await open(OLD)).shown()).toEqual({ kind: 'computer' });
    const { buttons } = await screen();
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('href')).toBe('/instalar?trocar');
    expect(buttons[0].target).toBe('_blank');
  });

  it('updates an old Android app in place and never asks to remove it', async () => {
    native(async () => ({ build: LAST_OLD_NAME_BUILD }));
    expect((await open('/')).shown()).toEqual({ kind: 'app', url: APK });
    const { text, buttons } = await screen();
    expect(text).not.toMatch(/desinstal|remov/i);
    expect(buttons).toHaveLength(1);
    expect(buttons[0].getAttribute('href')).toBe(APK);
  });

  it('gives the address to an Android app too old to download', async () => {
    native(async () => ({ version: 1 }));
    expect((await open('/')).shown()).toEqual({ kind: 'app', url: null });
    const { text, buttons } = await screen();
    expect(text).toContain('/instalar no navegador do celular');
    expect(buttons).toHaveLength(0);
  });

  it.each<[string, () => string]>([
    ['a browser tab', () => ((standalone = false), OLD)],
    ['a current installation', () => `${OLD}&uniover_rev=${APP_REVISION}`],
    ['a window that does not tell its installation', () => '/ajustes'],
    ['a device offline', () => ((online = false), OLD)],
    ['the switch off', () => ((site['/app-shell.json'] = { outdatedLock: false }), OLD)],
    ['a site without its configuration', () => (delete site['/app-shell.json'], OLD)],
    [
      'a site that still serves the old Android app',
      () => ((site['/instalar/app.json'] = { android: { build: LAST_OLD_NAME_BUILD } }), OLD),
    ],
    [
      'a site that still serves the old manifest',
      () => ((site['/manifest.webmanifest'] = { name: 'uniover', start_url: OLD }), OLD),
    ],
    [
      'the current Android app',
      () => (native(async () => ({ build: LAST_OLD_NAME_BUILD + 1 })), '/'),
    ],
    ['an Android app that does not answer', () => (native(() => Promise.reject(new Error())), '/')],
    ['an Android app without the function', () => ((userAgent = SHELL), '/')],
  ])('never shows on %s', async (_name, prepare) => {
    const lock = await open(prepare());
    expect(lock.shown()).toBeNull();
    expect(TestBed.inject(AppIdentityNotice).locked()).toBe(false);
    expect((await screen()).dialog).toBeNull();
  });

  describe('after the proof, in Chrome', () => {
    beforeEach(async () => {
      browser();
      expect((await open(OLD)).shown()).not.toBeNull();
      expect(await openAnother(CURRENT)).not.toBeNull();
    });

    it('stays on the next openings, although Chrome already changed the start_url', async () => {
      expect(await openAnother(CURRENT)).toEqual({ kind: 'android' });
      expect(await openAnother(CURRENT)).toEqual({ kind: 'android' });
    });

    it('ends when a tab gets the offer to install, which means that the app is gone', async () => {
      await openAnother('/', true);
      signal('beforeinstallprompt');
      expect(await openAnother(CURRENT)).toBeNull();
    });

    it('ends when the app is installed, also from the menu of the browser', async () => {
      await openAnother('/instalar', true);
      signal('appinstalled');
      expect(await openAnother(CURRENT)).toBeNull();
    });

    it('never covers the new installation when it comes before the old icon is removed', async () => {
      await openAnother('/', true);
      signal('appinstalled');
      // The old icon opens once more, with the start_url of its day.
      expect(await openAnother(OLD)).toBeNull();
      expect(await openAnother(CURRENT)).toBeNull();
    });

    it('never covers the new installation when it comes after the removal', async () => {
      await openAnother('/', true);
      signal('beforeinstallprompt');
      signal('appinstalled');
      expect(await openAnother(CURRENT)).toBeNull();
      expect(await openAnother(OLD)).toBeNull();
    });

    it('does not take the offer of an installed window, or of another app, for a removal', async () => {
      await openAnother(CURRENT);
      signal('beforeinstallprompt');
      await openAnother('/tv/', true);
      signal('beforeinstallprompt');
      signal('appinstalled');
      expect(await openAnother(CURRENT)).not.toBeNull();
    });

    it('does not guess which app was offered after the tab moved to another one', async () => {
      await openAnother('/tv/', true);
      history.replaceState(null, '', '/ajustes');
      signal('beforeinstallprompt');
      expect(await openAnother(CURRENT)).not.toBeNull();
      // An installation may be of either: both are free, because a new one is never locked.
      await openAnother('/tv/', true);
      history.replaceState(null, '', '/ajustes');
      signal('appinstalled');
      expect(await openAnother(CURRENT)).toBeNull();
    });
  });

  it.each<[string, () => void]>([
    ['without the two events', () => browser('Google Chrome', [])],
    ['without the event of the installation', () => browser(undefined, ['onbeforeinstallprompt'])],
    ['whose signs are not documented', () => browser('Samsung Internet')],
  ])('keeps the proof only for the window in a browser %s', async (_name, prepare) => {
    prepare();
    expect((await open(OLD)).shown()).not.toBeNull();
    expect(await openAnother(CURRENT)).toBeNull();
  });

  it('decides without the Android app when it never answers', async () => {
    vi.useFakeTimers();
    native(() => new Promise(() => undefined));
    const decided = vi.fn();
    void open('/').then(decided);
    await vi.advanceTimersByTimeAsync(7_999);
    expect(decided).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(decided).toHaveBeenCalledTimes(1);
    expect(TestBed.inject(OutdatedInstall).shown()).toBeNull();
    expect(TestBed.inject(AppIdentityNotice).locked()).toBe(false);
  });

  it('is on when the configuration does not have the switch', async () => {
    site['/app-shell.json'] = {};
    expect((await open(OLD)).shown()).not.toBeNull();
  });

  it('leaves with the connection and comes back with it', async () => {
    const lock = await open(OLD);
    online = false;
    window.dispatchEvent(new Event('offline'));
    expect(lock.shown()).toBeNull();
    online = true;
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(lock.shown()).not.toBeNull());
  });

  it('leaves on the return to the app after the switch was turned off', async () => {
    const lock = await open(OLD);
    site['/app-shell.json'] = { outdatedLock: false };
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(lock.shown()).toBeNull());
  });

  it('does not close by the back gesture and stays above a dialog that opens later', async () => {
    await open(OLD);
    const { dialog, fixture } = await screen();
    const show = vi.spyOn(dialog!, 'showModal');
    const cancel = new Event('cancel', { cancelable: true });
    dialog!.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);

    dialog!.open = false;
    dialog!.dispatchEvent(new Event('close'));
    expect(show).toHaveBeenCalledTimes(1);

    document.body.append(fixture.nativeElement as HTMLElement);
    const later = document.body.appendChild(document.createElement('dialog'));
    later.setAttribute('open', '');
    await vi.waitFor(() => expect(show).toHaveBeenCalledTimes(2));
    later.remove();
  });
});
