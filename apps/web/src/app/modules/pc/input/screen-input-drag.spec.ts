import { DirectNotSent } from '../../../core/direct/direct-channel';
import { DEFAULT_SCREEN_TOUCH } from '../data/screen-touch';
import { CHANNEL_TEXT, FAILED_TEXT, setup } from './screen-input-test-kit';

describe('ScreenInput', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('a drag on the image', () => {
    function startDrag() {
      const screen = setup();
      screen.tap(50, 25);
      screen.down(50, 25);
      vi.advanceTimersByTime(DEFAULT_SCREEN_TOUCH.dragHoldMs);
      return screen;
    }
    const actions = (screen: ReturnType<typeof setup>) =>
      screen.direct.command.mock.calls.map(([, body]) => body['action']);

    it('sends DOWN, the absolute positions and UP', () => {
      const screen = startDrag();

      screen.move(100, 50);
      screen.up(100, 50);

      expect(actions(screen)).toEqual(['DOWN', 'UP']);
      expect(screen.direct.sendAbsolute).toHaveBeenLastCalledWith(
        expect.objectContaining({ u: 32768, v: 32768 }),
      );
    });

    it('releases the button even when touch is no longer ready', () => {
      const screen = startDrag();

      screen.state.ready = false;
      screen.move(100, 50);
      screen.input.onCancel();

      expect(screen.direct.sendAbsolute).not.toHaveBeenCalled();
      expect(actions(screen)).toEqual(['DOWN', 'UP']);
    });

    it.each([
      [new DirectNotSent(), CHANNEL_TEXT],
      [new Error('closed'), FAILED_TEXT],
    ])('says why a position could not be sent (%o)', (error, text) => {
      const screen = startDrag();
      screen.direct.sendAbsolute.mockImplementation(() => {
        throw error;
      });

      screen.move(100, 50);

      expect(screen.input.notice()).toContain(text);
    });

    it('does not repeat a DOWN that never left', async () => {
      const screen = setup();
      screen.state.renewed = true;
      screen.direct.command.mockRejectedValue(new DirectNotSent());

      screen.tap(50, 25);
      screen.down(50, 25);
      await vi.advanceTimersByTimeAsync(DEFAULT_SCREEN_TOUCH.dragHoldMs);

      expect(screen.direct.command).toHaveBeenCalledOnce();
      expect(screen.renewal).not.toHaveBeenCalled();
    });
  });
});
