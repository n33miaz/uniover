import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HARDWARE_VOLUME_KEY, HardwareVolumeChoice } from '../../shared/input/hardware-volume';
import { TvStore } from './data/tv-store';
import { TvPageVolumeKeys } from './tv-page-volume-keys';
import { createFakeTvStore } from './tv-test-kit';

describe('TvPageVolumeKeys', () => {
  type Listener = (event: { key: string; repeat: boolean }) => void;
  const setEnabled = vi.fn<(options: { enabled: boolean }) => Promise<void>>();
  let listener: Listener | null;
  let store: ReturnType<typeof createFakeTvStore>;
  const shown = signal(true);

  const create = () => {
    const keys = TestBed.runInInjectionContext(() => new TvPageVolumeKeys(shown));
    TestBed.tick();
    return keys;
  };
  /** The answer of the last key, already seen by the code under test. */
  const answered = () => store.sendKey.mock.results.at(-1)!.value;

  beforeEach(() => {
    localStorage.removeItem(HARDWARE_VOLUME_KEY);
    listener = null;
    shown.set(true);
    setEnabled.mockReset().mockResolvedValue(undefined);
    const addListener = (_event: string, added: Listener) => {
      listener = added;
      return { remove: () => (listener = null) };
    };
    Object.defineProperty(window, 'Capacitor', {
      value: { Plugins: { UniOverVolume: { setEnabled, addListener } } },
      configurable: true,
    });
    store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    Reflect.deleteProperty(window, 'Capacitor');
    localStorage.removeItem(HARDWARE_VOLUME_KEY);
  });

  it('takes the buttons with the repeat interval of the remote and sends the keys of the TV', () => {
    expect(create().supported).toBe(true);

    expect(setEnabled.mock.calls).toEqual([[{ enabled: true, repeatMs: 250 }]]);
    listener!({ key: 'up', repeat: false });
    listener!({ key: 'down', repeat: false });
    expect(store.sendKey.mock.calls).toEqual([['VOLUME_UP'], ['VOLUME_DOWN']]);
  });

  it.each([
    ['the remote is not shown', () => shown.set(false)],
    ['the TV is not connected', () => store.status.set('unresponsive')],
    ['no command can go', () => store.canSend.set(false)],
    ['the person turned them off', () => TestBed.inject(HardwareVolumeChoice).set(false)],
  ])('gives the buttons back when %s', (_reason, change) => {
    create();
    expect(listener).not.toBeNull();

    change();
    TestBed.tick();

    expect(listener).toBeNull();
    expect(setEnabled).toHaveBeenLastCalledWith({ enabled: false });
  });

  it('drops a repeat while too many keys wait for an answer, but not a new press', () => {
    create();
    store.inFlightKeys.set(3);

    listener!({ key: 'up', repeat: true });
    expect(store.sendKey).not.toHaveBeenCalled();
    listener!({ key: 'up', repeat: false });
    expect(store.sendKey).toHaveBeenCalledTimes(1);
  });

  it('stops repeating after a refused key until the next press', async () => {
    create();
    store.sendKey.mockResolvedValueOnce(false);
    listener!({ key: 'up', repeat: false });
    await answered();

    listener!({ key: 'up', repeat: true });
    expect(store.sendKey).toHaveBeenCalledTimes(1);

    listener!({ key: 'up', repeat: false });
    await answered();
    listener!({ key: 'up', repeat: true });
    expect(store.sendKey).toHaveBeenCalledTimes(3);
  });

  it('gives the buttons back when its owner is destroyed', () => {
    create();

    TestBed.resetTestingModule();

    expect(listener).toBeNull();
    expect(setEnabled).toHaveBeenLastCalledWith({ enabled: false });
  });

  it('is not supported without the bridge of the app', () => {
    Reflect.deleteProperty(window, 'Capacitor');

    expect(create().supported).toBe(false);
    expect(listener).toBeNull();
  });
});
