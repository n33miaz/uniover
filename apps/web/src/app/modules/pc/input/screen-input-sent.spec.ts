import { DEFAULT_SCREEN_TOUCH } from '../data/screen-touch';
import { LONG_PRESS_MS } from './pad-gesture';
import { setup } from './screen-input-test-kit';

describe('ScreenInput', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('what tells that something went to the PC', () => {
    it('a tap, once it leaves', async () => {
      const { sent, tap } = setup();
      tap(50, 25);
      expect(sent).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(DEFAULT_SCREEN_TOUCH.doubleTapMs);
      expect(sent).toHaveBeenCalledOnce();
    });

    it('not a tap that cannot leave', async () => {
      const { state, sent, sendTap } = setup();
      state.accepts = false;
      await sendTap();
      expect(sent).not.toHaveBeenCalled();
    });

    it('each step of a drag on the image, from the press to the release', () => {
      const { sent, tap, down, move, up } = setup();
      tap(50, 25);
      down(50, 25);
      move(80, 25);
      const pressed = sent.mock.calls.length;
      move(120, 25);
      const dragged = sent.mock.calls.length;
      up(120, 25);
      expect(dragged).toBeGreaterThan(pressed);
      expect(sent.mock.calls.length).toBeGreaterThan(dragged);
    });

    it('a scroll on the image, and not the zoom', () => {
      const zoomed = setup();
      zoomed.pinchOpen();
      expect(zoomed.sent).not.toHaveBeenCalled();

      const { store, sent, down, move } = setup();
      down(50, 25, 1);
      down(80, 25, 2);
      move(50, 85, 1);
      move(80, 85, 2);
      expect(store.scrollPointer).toHaveBeenCalled();
      expect(sent).toHaveBeenCalledTimes(store.scrollPointer.mock.calls.length);
    });

    describe('on the touchpad', () => {
      const touchpad = () => {
        const kit = setup();
        kit.input.toggleMode();
        return kit;
      };

      it('a tap and a scroll', () => {
        const { store, sent, tap, down, move } = touchpad();
        tap(50, 25);
        expect(sent).toHaveBeenCalledOnce();
        down(50, 25, 1);
        down(80, 25, 2);
        move(50, 85, 1);
        move(80, 85, 2);
        expect(store.scrollPointer).toHaveBeenCalled();
        expect(sent.mock.calls.length).toBeGreaterThan(1);
      });

      it('a move only while it drags', () => {
        const { store, sent, down, move } = touchpad();
        down(50, 25);
        move(90, 25);
        expect(store.movePointer).toHaveBeenCalled();
        expect(sent).not.toHaveBeenCalled();
        store.dragging.mockReturnValue(true);
        move(130, 25);
        expect(sent).toHaveBeenCalled();
      });

      it('the press and the release of a long press', () => {
        const { sent, down, up } = touchpad();
        down(50, 25);
        vi.advanceTimersByTime(LONG_PRESS_MS);
        expect(sent).toHaveBeenCalledOnce();
        up(50, 25);
        expect(sent).toHaveBeenCalledTimes(2);
      });
    });
  });
});
