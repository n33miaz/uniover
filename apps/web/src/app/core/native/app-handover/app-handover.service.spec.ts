import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { APP_HANDOVER_DEFAULTS, HandoverEnv } from './app-handover.rules';
import {
  APP_HANDOVER_ENV,
  APP_HANDOVER_NAVIGATE,
  AppHandover,
  InstalledApp,
} from './app-handover.service';
import { AppHandoverTap } from './app-handover-tap';

const DAY = 24 * 60 * 60 * 1000;
const ENV: HandoverEnv = {
  userAgent:
    'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  topLevel: true,
  automated: false,
};

@Component({
  imports: [AppHandoverTap],
  template: `
    <div [appHandoverTap]="'button:enabled, .pad'">
      <button i18n type="button" id="key" (pointerdown)="log('down')" (click)="log('click')">
        <i>k</i>
      </button>
      <button i18n type="button" id="off" disabled>k</button>
      <div class="pad" (pointerdown)="log('pad')"></div>
      <p id="text"></p>
    </div>
    <button i18n type="button" id="outside" (click)="log('outside')">k</button>
  `,
})
class Host {
  readonly events: string[] = [];
  log(name: string) {
    this.events.push(name);
  }
}

describe('AppHandover', () => {
  let navigate: ReturnType<typeof vi.fn<(url: string) => void>>;

  const setup = (
    env: Partial<HandoverEnv & { installedApps: () => Promise<InstalledApp[]> }> = {},
  ) => {
    TestBed.resetTestingModule();
    navigate = vi.fn<(url: string) => void>();
    TestBed.configureTestingModule({
      providers: [
        { provide: APP_HANDOVER_ENV, useValue: { ...ENV, ...env } },
        { provide: APP_HANDOVER_NAVIGATE, useValue: navigate },
      ],
    });
    return TestBed.inject(AppHandover);
  };

  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '/tv?painel=apps');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 10) });
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    history.replaceState(null, '', '/');
  });

  it('opens the app at the same address, once per page', () => {
    const handover = setup();
    expect(handover.ready()).toBe(true);
    handover.open();
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^intent:\/\/[^/]+\/tv\?painel=apps#Intent;/),
    );
    expect(handover.ready()).toBe(false);
  });

  it('opens a screen of the app from a button, even while the browser is left alone', () => {
    const handover = setup();
    handover.cameBack();
    handover.stayInBrowser();
    handover.openScreen('/entrar', '/convite');
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^intent:\/\/[^/]+\/entrar#Intent;.*convite%3Fsem-app%3D1;end$/),
    );
  });

  it('opens no screen where the browser cannot open the app', () => {
    setup({ topLevel: false }).openScreen('/entrar', '/convite');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('is not ready in another browser nor at another address', () => {
    expect(setup({ topLevel: false }).ready()).toBe(false);
    history.replaceState(null, '', '/tv/convite');
    expect(setup().ready()).toBe(false);
  });

  it('waits seven days after the browser came back without the app', () => {
    const back = setup();
    back.cameBack();
    expect(back.ready()).toBe(false);
    vi.setSystemTime(Date.now() + 7 * DAY - 1);
    expect(setup().ready()).toBe(false);
    vi.setSystemTime(Date.now() + 1);
    expect(setup().ready()).toBe(true);
  });

  it('ends the wait when the browser says the app is installed', async () => {
    setup().cameBack();
    const installedApps = vi
      .fn<() => Promise<InstalledApp[]>>()
      .mockResolvedValue([{ platform: 'play', id: APP_HANDOVER_DEFAULTS.package }]);
    const handover = setup({ installedApps });
    expect(handover.ready()).toBe(false);
    await vi.waitFor(() => expect(handover.ready()).toBe(true));
  });

  it('does not try again on the page that has just come back, even with a positive answer', async () => {
    const handover = setup({
      installedApps: () =>
        Promise.resolve([{ platform: 'play', id: APP_HANDOVER_DEFAULTS.package }]),
    });
    handover.cameBack();
    await Promise.resolve();
    await Promise.resolve();
    expect(handover.ready()).toBe(false);
  });

  it.each<[string, () => Promise<InstalledApp[]>]>([
    ['nothing', () => Promise.resolve([])],
    ['only the web app', () => Promise.resolve([{ platform: 'webapp', id: '/tv/' }])],
    ['an error', () => Promise.reject(new Error('no'))],
  ])('keeps waiting when the browser answers %s', async (_name, installedApps) => {
    setup().cameBack();
    const handover = setup({ installedApps });
    await Promise.resolve();
    await Promise.resolve();
    expect(handover.ready()).toBe(false);
  });

  it('does not ask for the installed apps where there is no hand over', () => {
    const installedApps = vi.fn<() => Promise<InstalledApp[]>>().mockResolvedValue([]);
    setup({ topLevel: false, installedApps });
    expect(installedApps).not.toHaveBeenCalled();
  });

  it('keeps the choice of staying in the browser on the device, and its opposite opens the app', () => {
    setup().stayInBrowser();
    const handover = setup();
    expect(handover.staying()).toBe(true);
    expect(handover.ready()).toBe(false);
    handover.useApp();
    expect(handover.staying()).toBe(false);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(setup().ready()).toBe(true);
  });

  it('works for this visit when the storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const handover = setup();
    expect(handover.ready()).toBe(true);
    handover.stayInBrowser();
    expect(handover.ready()).toBe(false);
    vi.restoreAllMocks();
  });

  describe('the first tap', () => {
    let host: Host;
    let root: HTMLElement;
    const at = (selector: string) => root.querySelector<HTMLElement>(selector)!;
    const fire = (selector: string, type: string, pointerId = 1) =>
      at(selector).dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerId }),
      );
    const tap = (selector: string) => {
      fire(selector, 'pointerdown');
      fire(selector, 'pointerup');
      at(selector).click();
    };
    const mount = (env: Partial<HandoverEnv> = {}) => {
      setup(env);
      const fixture = TestBed.createComponent(Host);
      fixture.detectChanges();
      host = fixture.componentInstance;
      root = fixture.nativeElement;
      document.body.append(root);
      return fixture;
    };
    afterEach(() => root.remove());

    it('goes to the app and does not reach the control; the second one does', () => {
      mount();
      tap('#key i');
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(host.events).toEqual([]);
      tap('#key');
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(host.events).toEqual(['down', 'click']);
    });

    it('goes to the app from a surface that never clicks', () => {
      mount();
      fire('.pad', 'pointerdown');
      fire('.pad', 'pointerup');
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(host.events).toEqual([]);
    });

    it('goes to the app from a click with no pointer (keyboard, screen reader)', () => {
      mount();
      at('#key').click();
      expect(navigate).toHaveBeenCalledTimes(1);
      expect(host.events).toEqual([]);
    });

    it('is not spent by a drag, a second finger, a disabled button or what is not a control', () => {
      mount();
      fire('#key', 'pointerdown');
      fire('#key', 'pointercancel');
      fire('#key', 'pointerup', 2);
      tap('#off');
      tap('#text');
      tap('#outside');
      expect(navigate).not.toHaveBeenCalled();
      expect(host.events).toEqual(['outside']);
      tap('#key');
      expect(navigate).toHaveBeenCalledTimes(1);
    });

    it('works as always in another browser and after the screen is gone', () => {
      mount({ topLevel: false });
      tap('#key');
      expect(host.events).toEqual(['down', 'click']);
      root.remove();
      mount().destroy();
      document.body.append(root);
      root.innerHTML = '<button id="key"></button>';
      tap('#key');
      expect(navigate).not.toHaveBeenCalled();
    });
  });
});
