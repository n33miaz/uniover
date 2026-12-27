import { HttpErrorResponse } from '@angular/common/http';
import { DirectChannel, DirectNotSent } from '../../../core/direct/direct-channel';
import type { PcStore } from '../data/pc-store';
import type { PcScreenAccess } from '../data/screen-access';
import type { ScreenFrameView } from '../data/screen-connection-state';
import { DEFAULT_SCREEN_TOUCH } from '../data/screen-touch';
import { LONG_PRESS_MS } from './pad-gesture';
import { ScreenInput } from './screen-input';
import type { PcSwitchAway } from './switch-away';

const CHANNEL_TEXT = 'precisa do canal direto';
const STALE_TEXT = 'Os monitores do PC mudaram';
const ELEVATED_TEXT = 'janela de administrador';
const FAILED_TEXT = 'O toque não chegou ao PC';

/** The image at rest is 200x100, drawn at (10, 20) of the window. */
const LEFT = 10;
const TOP = 20;

interface Box {
  clientWidth: number;
  clientHeight: number;
  offsetLeft?: number;
  offsetTop?: number;
  clientLeft?: number;
  clientTop?: number;
}

function element(box: Box): HTMLElement {
  return {
    offsetLeft: 0,
    offsetTop: 0,
    clientLeft: 0,
    clientTop: 0,
    ...box,
    getBoundingClientRect: () => ({ left: LEFT, top: TOP }),
  } as unknown as HTMLElement;
}

function setup() {
  const state = {
    touch: true,
    hasFrame: true,
    ready: true,
    accepts: true,
    renewed: false,
    control: 'control-1' as string | null,
    stage: element({ clientWidth: 200, clientHeight: 100 }) as HTMLElement | undefined,
    frame: undefined as HTMLElement | undefined,
    painted: {
      monitor: { id: 2, width: 1920, height: 1080 },
      layout: 7,
    } as unknown as ScreenFrameView | null,
  };
  const store = {
    movePointer: vi.fn(),
    scrollPointer: vi.fn(),
    click: vi.fn(),
    startDrag: vi.fn(),
    release: vi.fn(),
    dragging: vi.fn(() => false),
    beginGesture: vi.fn(),
    endGesture: vi.fn(),
  };
  const direct = {
    accepts: vi.fn(() => state.accepts),
    command: vi.fn<(type: string, body: Record<string, unknown>) => Promise<void>>(() =>
      Promise.resolve(),
    ),
    sendAbsolute: vi.fn(),
    pcSessionId: vi.fn(() => state.control),
  };
  const switchAway = { touched: vi.fn(), released: vi.fn(), moved: vi.fn() };
  const renewal = vi.fn(() => Promise.resolve(state.renewed));
  const watchRenewal = vi.fn(() => renewal);
  const sent = vi.fn();
  const input = new ScreenInput({
    access: { touch: () => state.touch } as unknown as PcScreenAccess,
    store: store as unknown as PcStore,
    direct: direct as unknown as DirectChannel,
    stage: () => state.stage,
    frame: () => state.frame,
    hasFrame: () => state.hasFrame,
    touchReady: () => state.ready,
    painted: () => state.painted,
    watchRenewal,
    switchAway: switchAway as unknown as PcSwitchAway,
    sent,
  });

  /** `x` and `y` are measured from the top left corner of the image at rest. */
  const event = (x: number, y: number, id: number | undefined = 1) => ({
    pointerId: id,
    clientX: x + LEFT,
    clientY: y + TOP,
    timeStamp: Date.now(),
    preventDefault: vi.fn(),
    currentTarget: null as unknown,
  });
  const asPointer = (value: unknown) => value as PointerEvent;
  const down = (x: number, y: number, id = 1) => input.onDown(asPointer(event(x, y, id)));
  const move = (x: number, y: number, id = 1) => input.onMove(asPointer(event(x, y, id)));
  const up = (x: number, y: number, id = 1) => input.onUp(asPointer(event(x, y, id)));
  const tap = (x: number, y: number) => {
    down(x, y);
    up(x, y);
  };
  /** A tap, sent after the wait for a second one, with its answer already heard. */
  const sendTap = async (x = 50, y = 25) => {
    tap(x, y);
    await vi.advanceTimersByTimeAsync(DEFAULT_SCREEN_TOUCH.doubleTapMs);
  };
  /** Opens two fingers from 80 px apart to 160 px, around the middle of the image: zoom 2. */
  const pinchOpen = () => {
    down(60, 50, 1);
    down(140, 50, 2);
    move(20, 50, 1);
    move(180, 50, 2);
  };
  const lift = () => {
    up(0, 0, 1);
    up(0, 0, 2);
  };

  return {
    state,
    store,
    direct,
    switchAway,
    sent,
    watchRenewal,
    renewal,
    input,
    event,
    asPointer,
    down,
    move,
    up,
    tap,
    sendTap,
    pinchOpen,
    lift,
  };
}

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
