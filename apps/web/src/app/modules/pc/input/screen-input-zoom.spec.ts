import { DEFAULT_SCREEN_TOUCH } from '../data/screen-touch';
import { element, setup } from './screen-input-test-kit';

describe('ScreenInput', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('the local zoom', () => {
    it('follows the pinch without sending anything to the PC', () => {
      const { input, direct, store, pinchOpen, lift } = setup();

      pinchOpen();
      lift();

      expect(input.scale()).toBe(2);
      expect(input.viewTransform()).toBe('translate(-100px, -50px) scale(2)');
      expect(input.pinchTick()).toBeGreaterThan(0);
      expect(direct.command).not.toHaveBeenCalled();
      expect(store.scrollPointer).not.toHaveBeenCalled();
    });

    it('stops at 4 times', () => {
      const { input, down, move } = setup();

      down(95, 50, 1);
      down(105, 50, 2);
      move(20, 50, 1);
      move(180, 50, 2);

      expect(input.scale()).toBe(4);
    });

    it('rests again when a pinch ends back at the normal size', () => {
      const { input, move, pinchOpen, lift } = setup();

      pinchOpen();
      move(80, 80, 1);
      move(120, 80, 2);
      expect(input.scale()).toBe(1);
      expect(input.viewTransform()).not.toBeNull();
      lift();

      expect(input.viewTransform()).toBeNull();
    });

    it('turns a double tap on the enlarged image into the way back', async () => {
      const { input, direct, tap, pinchOpen, lift } = setup();
      pinchOpen();
      lift();

      tap(100, 50);
      tap(100, 50);
      await vi.advanceTimersByTimeAsync(DEFAULT_SCREEN_TOUCH.doubleTapMs);

      expect(input.scale()).toBe(1);
      expect(input.viewTransform()).toBeNull();
      expect(direct.command).not.toHaveBeenCalled();
    });

    it('sends a double click for a double tap at the normal size', () => {
      const { direct, tap } = setup();

      tap(50, 25);
      tap(50, 25);

      expect(direct.command).toHaveBeenCalledOnce();
      expect(direct.command.mock.calls[0][1]).toMatchObject({ action: 'DOUBLE' });
    });

    it('drops a waiting tap when a changed image is reset', async () => {
      const { input, direct, tap, pinchOpen, lift } = setup();
      pinchOpen();
      lift();

      tap(100, 50);
      input.resetZoom();
      await vi.advanceTimersByTimeAsync(DEFAULT_SCREEN_TOUCH.doubleTapMs);

      expect(direct.command).not.toHaveBeenCalled();
    });

    it('keeps a waiting tap when the image was already at rest', async () => {
      const { input, direct, tap } = setup();

      tap(50, 25);
      input.resetZoom();
      await vi.advanceTimersByTimeAsync(DEFAULT_SCREEN_TOUCH.doubleTapMs);

      expect(direct.command).toHaveBeenCalledOnce();
    });

    it('scrolls the PC when two fingers move together', () => {
      const { input, store, down, move } = setup();

      down(60, 30, 1);
      down(140, 30, 2);
      move(60, 60, 1);
      move(140, 60, 2);

      // One step for each finger reported, adding up to the way the pair went.
      expect(store.scrollPointer.mock.calls).toEqual([
        [0, 15],
        [0, 15],
      ]);
      expect(input.viewTransform()).toBeNull();
    });
  });

  describe('the empty part of the frame', () => {
    /** A frame 300 px tall with the image in its middle. */
    function withEmptyPart() {
      const screen = setup();
      screen.state.stage = element({ clientWidth: 200, clientHeight: 100, offsetTop: 100 });
      screen.state.frame = element({ clientWidth: 200, clientHeight: 300 });
      screen.input.syncStage();
      return screen;
    }

    it('moves the image with one finger, and a double tap there puts it back', () => {
      const { input, direct, down, move, up, tap } = withEmptyPart();

      down(50, -50);
      move(50, -20);
      up(50, -20);
      expect(input.viewTransform()).toBe('translate(0px, 30px) scale(1)');

      tap(50, -50);
      tap(50, -50);

      expect(input.viewTransform()).toBeNull();
      expect(direct.command).not.toHaveBeenCalled();
    });
  });

  describe('syncStage', () => {
    it.each([
      ['missing', undefined],
      ['without width', element({ clientWidth: 0, clientHeight: 100 })],
      ['without height', element({ clientWidth: 200, clientHeight: 0 })],
    ])('does nothing while the image element is %s', (_case, stage) => {
      const { state, input } = setup();
      state.stage = stage;

      expect(input.syncStage()).toBe(false);
    });

    it.each([
      ['no frame element', undefined],
      ['a frame without width', element({ clientWidth: 0, clientHeight: 300 })],
      ['a frame without height', element({ clientWidth: 300, clientHeight: 0 })],
    ])('takes the image itself as the window with %s', (_case, frame) => {
      const { state, input, down, move } = setup();
      state.frame = frame;
      expect(input.syncStage()).toBe(false);

      // Nothing is empty, so a finger below the image lands on no image and drags it, held inside its own area.
      down(50, 150);
      move(50, 650);

      expect(input.viewTransform()).toBe('translate(0px, 20px) scale(1)');
    });

    /** Moves the image down, then shrinks the frame so that it has to come back. */
    function shrinkUnderMovedImage() {
      const screen = setup();
      screen.state.stage = element({ clientWidth: 200, clientHeight: 100, offsetTop: 100 });
      screen.state.frame = element({ clientWidth: 200, clientHeight: 300 });
      screen.down(50, -50);
      screen.move(50, 100);
      screen.up(50, 100);
      return screen;
    }

    it('says the image moved, and lets go of the finger, when the frame shrinks', () => {
      const { state, input, down } = shrinkUnderMovedImage();
      down(50, 160);
      expect(input.touching).toBe(true);

      state.frame = element({ clientWidth: 200, clientHeight: 200 });

      expect(input.syncStage()).toBe(true);
      expect(input.viewTransform()).toBe('translate(0px, 20px) scale(1)');
      expect(input.touching).toBe(false);
      expect(input.syncStage()).toBe(false);
    });

    it('ignores the finger that finds the image out of place', () => {
      const { state, input, down } = shrinkUnderMovedImage();
      state.frame = element({ clientWidth: 200, clientHeight: 200 });

      down(50, 50);

      expect(input.touching).toBe(false);
    });

    it('keeps the touchpad gesture going when the image moves', () => {
      const { state, input, down, switchAway } = shrinkUnderMovedImage();
      input.toggleMode();
      down(50, 50);

      state.frame = element({ clientWidth: 200, clientHeight: 200 });

      expect(input.syncStage()).toBe(true);
      expect(input.touching).toBe(true);
      expect(switchAway.released).not.toHaveBeenCalled();
    });
  });
});
