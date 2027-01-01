import { LONG_PRESS_MS } from './pad-gesture';
import { setup } from './screen-input-test-kit';

describe('ScreenInput', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('the touchpad', () => {
    function touchpad() {
      const screen = setup();
      screen.input.toggleMode();
      return screen;
    }

    it('is turned on and off by toggleMode', () => {
      const { input } = touchpad();
      expect(input.mode()).toBe('pad');

      input.toggleMode();

      expect(input.mode()).toBe('direct');
    });

    it('works while the frame is not ready for touch', () => {
      const { state, input, down } = touchpad();
      state.ready = false;

      down(50, 25);

      expect(input.touching).toBe(true);
    });

    it('moves the pointer by steps and never sends a tap on the image', () => {
      const { store, switchAway, direct, down, move, up } = touchpad();

      down(50, 25);
      vi.advanceTimersByTime(16);
      move(80, 25);
      up(80, 25);

      expect(store.movePointer).toHaveBeenCalledExactlyOnceWith(30, 0, 16);
      expect(switchAway.moved).toHaveBeenCalledOnce();
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('takes a finger that lands outside the image, on any side of it', () => {
      const { store, down, move, up } = touchpad();

      for (const [x, y] of [
        [-8, -15],
        [260, 50],
        [100, 400],
      ]) {
        store.movePointer.mockClear();
        down(x, y);
        vi.advanceTimersByTime(16);
        move(x + 30, y);
        up(x + 30, y);
        expect(store.movePointer, `${x},${y}`).toHaveBeenCalledExactlyOnceWith(30, 0, 16);
      }
    });

    it('begins one gesture for all the fingers and ends it with the last', () => {
      const { store, switchAway, down, up } = touchpad();

      down(50, 25, 1);
      down(80, 25, 2);
      up(50, 25, 1);

      expect(store.beginGesture).toHaveBeenCalledOnce();
      expect(switchAway.touched).toHaveBeenCalledTimes(2);
      expect(store.endGesture).not.toHaveBeenCalled();
      expect(switchAway.released).not.toHaveBeenCalled();

      up(80, 25, 2);

      expect(store.endGesture).toHaveBeenCalledOnce();
      expect(switchAway.released).toHaveBeenCalledOnce();
      expect(store.click).toHaveBeenCalledExactlyOnceWith('RIGHT');
    });

    it('clicks on a short tap', () => {
      const { store, tap } = touchpad();

      tap(50, 25);

      expect(store.click).toHaveBeenCalledExactlyOnceWith('LEFT');
    });

    it('scrolls with two fingers', () => {
      const { store, down, move } = touchpad();

      down(50, 25, 1);
      down(80, 25, 2);
      move(50, 85, 1);
      move(80, 85, 2);

      expect(store.scrollPointer).toHaveBeenCalled();
      expect(store.movePointer).not.toHaveBeenCalled();
    });

    it('holds the button on a long press and releases it with retries', () => {
      const { store, down, up } = touchpad();

      down(50, 25);
      vi.advanceTimersByTime(LONG_PRESS_MS);
      expect(store.startDrag).toHaveBeenCalledOnce();
      up(50, 25);

      expect(store.release).toHaveBeenCalledExactlyOnceWith({ persistent: true });
    });

    it('lets go of everything when the system takes the touch', () => {
      const { input, store, switchAway, down } = touchpad();
      down(50, 25);
      vi.advanceTimersByTime(LONG_PRESS_MS);

      input.onCancel();

      expect(store.release).toHaveBeenCalledOnce();
      expect(switchAway.released).toHaveBeenCalledOnce();
      expect(input.touching).toBe(false);
    });

    it('has nothing to report as released when no finger is down', () => {
      const { input, switchAway } = touchpad();

      input.settleTouch();

      expect(switchAway.released).not.toHaveBeenCalled();
    });
  });
});
