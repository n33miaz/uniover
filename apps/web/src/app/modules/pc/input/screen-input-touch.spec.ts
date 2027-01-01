import { HttpErrorResponse } from '@angular/common/http';
import { DirectNotSent } from '../../../core/direct/direct-channel';
import type { ScreenFrameView } from '../data/screen-connection-state';
import { DEFAULT_SCREEN_TOUCH } from '../data/screen-touch';
import { CHANNEL_TEXT, STALE_TEXT, ELEVATED_TEXT, FAILED_TEXT, element, setup } from './screen-input-test-kit';

describe('ScreenInput', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts in direct touch, at rest, with no notice', () => {
    const { input } = setup();

    expect(input.mode()).toBe('direct');
    expect(input.notice()).toBeNull();
    expect(input.scale()).toBe(1);
    expect(input.pinchTick()).toBe(0);
    expect(input.viewTransform()).toBeNull();
    expect(input.touching).toBe(false);
  });

  describe('a finger landing', () => {
    it.each([
      ['the PC takes no touch', { touch: false }],
      ['there is no frame', { hasFrame: false }],
    ])('is left to the browser when %s', (_case, patch) => {
      const { state, input, event, asPointer } = setup();
      Object.assign(state, patch);
      const landing = event(50, 25);

      input.onDown(asPointer(landing));

      expect(landing.preventDefault).not.toHaveBeenCalled();
      expect(input.touching).toBe(false);
    });

    it('captures the pointer on the element that heard it', () => {
      const { input, event, asPointer } = setup();
      const setPointerCapture = vi.fn();
      const landing = { ...event(50, 25, 9), currentTarget: { setPointerCapture } };

      input.onDown(asPointer(landing));

      expect(landing.preventDefault).toHaveBeenCalled();
      expect(setPointerCapture).toHaveBeenCalledWith(9);
    });

    it('is ignored without the image element, on landing and on moving', () => {
      const { state, input, down, move } = setup();
      state.stage = undefined;

      down(50, 25);
      move(80, 25);

      expect(input.touching).toBe(false);
    });

    it('takes a pointer with no id as finger 0', () => {
      const { input, event, asPointer } = setup();
      const finger = { ...event(50, 25), pointerId: undefined };

      input.onDown(asPointer(finger));
      expect(input.touching).toBe(true);
      input.onMove(asPointer(finger));
      input.onUp(asPointer(finger));

      expect(input.touching).toBe(false);
    });

    it('is ignored in direct touch while the frame is not ready for touch', () => {
      const { state, input, down } = setup();
      state.ready = false;

      down(50, 25);

      expect(input.touching).toBe(false);
    });
  });

  describe('a tap on the image', () => {
    it('sends the point relative to the painted monitor', async () => {
      const { direct, sendTap } = setup();

      await sendTap(50, 25);

      expect(direct.command).toHaveBeenCalledExactlyOnceWith('pc.tap.v1', {
        m: 2,
        l: 7,
        u: 16384,
        v: 16384,
        w: 1920,
        h: 1080,
        button: 'LEFT',
        action: 'CLICK',
      });
    });

    it('discounts the border of the image element', async () => {
      const { state, direct, sendTap } = setup();
      state.stage = element({ clientWidth: 200, clientHeight: 100, clientLeft: 5, clientTop: 5 });

      await sendTap(55, 30);

      expect(direct.command.mock.calls[0][1]).toMatchObject({ u: 16384, v: 16384 });
    });

    it('sends 0 as the layout of a frame that has none', async () => {
      const { state, direct, sendTap } = setup();
      state.painted = { monitor: { id: 1, width: 10, height: 10 } } as unknown as ScreenFrameView;

      await sendTap();

      expect(direct.command.mock.calls[0][1]).toMatchObject({ l: 0 });
    });

    it('sends a right click for a finger that stays still', () => {
      const { direct, down } = setup();

      down(50, 25);
      vi.advanceTimersByTime(DEFAULT_SCREEN_TOUCH.longPressMs);

      expect(direct.command.mock.calls[0][1]).toMatchObject({ button: 'RIGHT', action: 'CLICK' });
    });

    it('sends nothing with no painted frame', async () => {
      const { state, direct, sendTap } = setup();
      state.painted = null;

      await sendTap();

      expect(direct.command).not.toHaveBeenCalled();
    });

    it('sends nothing when touch stops being ready during the wait', async () => {
      const { state, direct, tap } = setup();

      tap(50, 25);
      state.ready = false;
      await vi.advanceTimersByTimeAsync(DEFAULT_SCREEN_TOUCH.doubleTapMs);

      expect(direct.command).not.toHaveBeenCalled();
    });

    it('says the channel is needed when the PC channel does not list the tap', async () => {
      const { state, input, direct, watchRenewal, sendTap } = setup();
      state.accepts = false;

      await sendTap();

      expect(input.notice()).toContain(CHANNEL_TEXT);
      expect(direct.command).not.toHaveBeenCalled();
      expect(watchRenewal).not.toHaveBeenCalled();
    });

    it('clears the notice once a tap arrives', async () => {
      const { input, sendTap } = setup();
      input.notice.set('old');

      await sendTap();

      expect(input.notice()).toBeNull();
    });

    it.each([
      ['never left', new DirectNotSent()],
      ['was refused before running', new HttpErrorResponse({ status: 400 })],
    ])('goes once more in the new session when it %s', async (_case, error) => {
      const { state, input, direct, sendTap } = setup();
      state.renewed = true;
      direct.command.mockRejectedValueOnce(error);

      await sendTap();

      expect(direct.command).toHaveBeenCalledTimes(2);
      expect(direct.command.mock.calls[1]).toEqual(direct.command.mock.calls[0]);
      expect(input.notice()).toBeNull();
    });

    it('is not repeated on the control that replaced the one it was made on', async () => {
      const { state, input, direct, renewal, sendTap } = setup();
      direct.command.mockRejectedValueOnce(new DirectNotSent());
      renewal.mockImplementationOnce(async () => {
        state.control = 'control-2';
        return true;
      });

      await sendTap();

      expect(renewal).toHaveBeenCalledOnce();
      expect(direct.command).toHaveBeenCalledOnce();
      expect(input.notice()).toBeNull();
    });

    it.each([
      ['an arrival', () => Promise.resolve()],
      ['a failure', () => Promise.reject(new HttpErrorResponse({ status: 504 }))],
    ])(
      'leaves the notice of the present control as it is after %s in the last one',
      async (_case, end) => {
        const { state, input, direct, sendTap } = setup();
        let late!: () => void;
        direct.command.mockImplementationOnce(() =>
          new Promise<void>((resolve) => (late = resolve)).then(end),
        );
        await sendTap();
        state.control = 'control-2';
        input.notice.set('present');

        late();
        await vi.advanceTimersByTimeAsync(0);

        expect(input.notice()).toBe('present');
      },
    );

    it('still says the tap was lost when no other control took over', async () => {
      const { state, input, direct, sendTap } = setup();
      direct.command.mockImplementationOnce(async () => {
        state.control = null;
        throw new DirectNotSent();
      });

      await sendTap();

      expect(input.notice()).toContain(CHANNEL_TEXT);
    });

    it('is not sent a third time when the second try fails too', async () => {
      const { state, input, direct, sendTap } = setup();
      state.renewed = true;
      direct.command.mockRejectedValue(new DirectNotSent());

      await sendTap();

      expect(direct.command).toHaveBeenCalledTimes(2);
      expect(input.notice()).toContain(CHANNEL_TEXT);
    });

    it('is not repeated when no new session took over', async () => {
      const { input, direct, renewal, sendTap } = setup();
      direct.command.mockRejectedValue(new DirectNotSent());

      await sendTap();

      expect(renewal).toHaveBeenCalledOnce();
      expect(direct.command).toHaveBeenCalledOnce();
      expect(input.notice()).toContain(CHANNEL_TEXT);
    });

    it('is not repeated after a failure that may have run it', async () => {
      const { state, direct, renewal, sendTap } = setup();
      state.renewed = true;
      direct.command.mockRejectedValue(new HttpErrorResponse({ status: 502 }));

      await sendTap();

      expect(renewal).not.toHaveBeenCalled();
      expect(direct.command).toHaveBeenCalledOnce();
    });

    it.each([
      ['stale layout', { status: 502, error: { agentError: 'stale_layout' } }, STALE_TEXT],
      ['elevated window', { status: 502, error: { agentError: 'elevated_window' } }, ELEVATED_TEXT],
      ['other agent error', { status: 502, error: { agentError: 'failed' } }, FAILED_TEXT],
      ['server timeout', { status: 504 }, FAILED_TEXT],
    ])('explains a refusal: %s', async (_case, init, text) => {
      const { input, direct, sendTap } = setup();
      direct.command.mockRejectedValue(new HttpErrorResponse(init));

      await sendTap();

      expect(input.notice()).toContain(text);
    });

    it.each([
      ['null', null],
      ['a string', 'boom'],
    ])('reports a failed tap when the error is %s', async (_case, error) => {
      const { input, direct, sendTap } = setup();
      direct.command.mockRejectedValue(error);

      await sendTap();

      expect(input.notice()).toContain(FAILED_TEXT);
    });
  });
});
