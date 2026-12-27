import { canVibrate, setHapticsEnabled, tick } from './haptics';

/** jsdom has neither `vibrate` nor `matchMedia` here: each test says what the device has. */
function device(options: { vibrate?: unknown; reducedMotion?: boolean }): void {
  Object.defineProperty(navigator, 'vibrate', { value: options.vibrate, configurable: true });
  Object.defineProperty(window, 'matchMedia', {
    value: (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' && options.reducedMotion === true,
    }),
    configurable: true,
  });
}

describe('haptics', () => {
  const vibrate = vi.fn<(ms: number) => boolean>();

  beforeEach(() => {
    vibrate.mockReset();
  });
  afterEach(() => {
    setHapticsEnabled(true);
    Reflect.deleteProperty(navigator, 'vibrate');
    Reflect.deleteProperty(window, 'matchMedia');
  });

  it('vibrates for a short time, or for the time asked', () => {
    device({ vibrate });
    tick();
    tick(20);
    expect(vibrate.mock.calls).toEqual([[8], [20]]);
  });

  it('stays still for who asked the device for less motion', () => {
    device({ vibrate, reducedMotion: true });
    tick();
    expect(vibrate).not.toHaveBeenCalled();
  });

  it('never breaks the tap when the device refuses to vibrate', () => {
    vibrate.mockImplementation(() => {
      throw new Error('refused');
    });
    device({ vibrate });
    expect(() => tick()).not.toThrow();
    expect(vibrate).toHaveBeenCalledOnce();
  });

  it('offers the vibration only where the device has it', () => {
    device({ vibrate });
    expect(canVibrate()).toBe(true);
    // The setting turned off does not take the choice away from who wants it back.
    setHapticsEnabled(false);
    expect(canVibrate()).toBe(true);
    device({ vibrate: undefined });
    expect(canVibrate()).toBe(false);
    expect(() => tick()).not.toThrow();
  });
});
