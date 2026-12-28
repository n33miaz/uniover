import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { TvAddApi } from './data/tv-add-api';
import { TvApi } from './data/tv-api';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPage } from './tv-page';
import { FakeTvStore, createFakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const render = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const menuButton = () =>
    root.querySelector<HTMLButtonElement>('.head button[aria-label="Mais opções"]')!;
  const menuRow = (name: string) =>
    [
      ...root.querySelectorAll<HTMLButtonElement>(
        'app-tv-menu button.ui-row, app-tv-menu button.tile',
      ),
    ].find((row) => row.textContent?.includes(name))!;
  const chooseOnTv = async (name: string) => {
    menuButton().click();
    await render();
    menuRow(name).click();
    await render();
    await render();
  };

  beforeEach(async () => {
    localStorage.clear();
    store = createFakeTvStore();
    const pairApi = {
      hasPcPairingHistory: vi.fn<TvApi['hasPcPairingHistory']>().mockResolvedValue(false),
      pair: vi.fn<(code?: string) => Promise<void>>().mockResolvedValue(undefined),
      cancelPair: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: pairApi },
        { provide: TvAddApi, useValue: { pcs: vi.fn().mockResolvedValue([]) } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: 'tv-page-user',
      email: 'tv@example.com',
      displayName: 'TV',
    });
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await render();
  });

  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  describe('volume buttons of the phone', () => {
    interface Press {
      key: 'up' | 'down';
      repeat: boolean;
    }
    let listeners: Set<(event: Press) => void>;
    let setEnabled: ReturnType<typeof vi.fn<(options: { enabled: boolean }) => Promise<unknown>>>;
    const isOn = () => setEnabled.mock.lastCall?.[0].enabled ?? false;
    const press = (key: Press['key'], repeat = false) =>
      listeners.forEach((listener) => listener({ key, repeat }));
    const volumeSwitch = () =>
      root.querySelector<HTMLInputElement>('app-tv-panel input[aria-labelledby="tv-volume-keys"]');

    beforeEach(() => {
      listeners = new Set();
      setEnabled = vi
        .fn<(options: { enabled: boolean }) => Promise<unknown>>()
        .mockResolvedValue(undefined);
      const addListener = (_name: string, listener: (event: Press) => void) => {
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      };
      Object.defineProperty(window, 'Capacitor', {
        value: { Plugins: { UniOverVolume: { setEnabled, addListener } } },
        configurable: true,
      });
      // The page of the outer setup was created in a browser.
      fixture.destroy();
      store.tvs.set([makeTv('tv-1')]);
    });

    afterEach(() => {
      fixture.destroy();
      Reflect.deleteProperty(window, 'Capacitor');
      Reflect.deleteProperty(document, 'visibilityState');
    });

    const open = async () => {
      fixture = TestBed.createComponent(TvPage);
      root = fixture.nativeElement;
      await render();
    };
    const show = (state: 'visible' | 'hidden') => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    };

    it('sends the volume keys of the TV', async () => {
      await open();
      expect(isOn()).toBe(true);
      press('up');
      press('down');
      expect(store.sendKey.mock.calls).toEqual([['VOLUME_UP'], ['VOLUME_DOWN']]);
    });

    it('takes the buttons only while the TV is connected', async () => {
      store.status.set('loading');
      await open();
      expect(setEnabled).not.toHaveBeenCalled();
      store.status.set('hot');
      await render();
      expect(isOn()).toBe(true);
      store.status.set('tv-unreachable');
      await render();
      expect(isOn()).toBe(false);
      store.status.set('hot');
      store.canSend.set(false);
      await render();
      expect(isOn()).toBe(false);
    });

    it('gives them back while the page is hidden and when it is left', async () => {
      await open();
      show('hidden');
      expect(isOn()).toBe(false);
      show('visible');
      expect(isOn()).toBe(true);
      fixture.destroy();
      expect(isOn()).toBe(false);
      expect(listeners.size).toBe(0);
    });

    it('gives them back under the help guides', async () => {
      await open();
      await chooseOnTv('Ajuda');
      expect(isOn()).toBe(false);
    });

    it('skips repeats while too many keys wait for the TV, never a new press', async () => {
      await open();
      store.inFlightKeys.set(3);
      press('up', true);
      expect(store.sendKey).not.toHaveBeenCalled();
      press('up');
      expect(store.sendKey).toHaveBeenCalledTimes(1);
    });

    it('stops repeating after a failure until the next press', async () => {
      await open();
      store.sendKey.mockResolvedValueOnce(false);
      press('up');
      await render();
      press('up', true);
      expect(store.sendKey).toHaveBeenCalledTimes(1);
      press('up');
      press('up', true);
      expect(store.sendKey).toHaveBeenCalledTimes(3);
    });

    it('has a switch in the menu, on by default and remembered on the device', async () => {
      await open();
      menuButton().click();
      await render();
      expect(volumeSwitch()!.checked).toBe(true);
      volumeSwitch()!.click();
      await render();
      expect(isOn()).toBe(false);

      fixture.destroy();
      setEnabled.mockClear();
      await open();
      expect(setEnabled).not.toHaveBeenCalled();
      menuButton().click();
      await render();
      expect(volumeSwitch()!.checked).toBe(false);
      volumeSwitch()!.click();
      await render();
      expect(isOn()).toBe(true);
    });

    it('shows no switch in a browser', async () => {
      Reflect.deleteProperty(window, 'Capacitor');
      await open();
      menuButton().click();
      await render();
      expect(root.querySelector('app-tv-menu')).not.toBeNull();
      expect(volumeSwitch()).toBeNull();
    });
  });
});
