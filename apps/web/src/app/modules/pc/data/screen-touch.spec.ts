import { vi } from 'vitest';
import { fakeTimers } from '../input/pad-gesture-test-kit';
import {
  DEFAULT_IMAGE_VIEW,
  DEFAULT_SCREEN_TOUCH,
  ImageView,
  MAX_ZOOM,
  RELATIVE_MAX,
  ScreenTouch,
  type ScreenTouchHandlers,
  tapTarget,
} from './screen-touch';
import type { ScreenMonitor } from './screen-viewer';

const MONITOR: ScreenMonitor = { id: 7, primary: true, width: 1920, height: 1080 };
const BOX = { width: 400, height: 225 };
const LAYOUT = 0xdead_beef;

describe('tapTarget', () => {
  it('maps the corners to 0 and 65535 and the middle to the middle', () => {
    expect(tapTarget(MONITOR, LAYOUT, { x: 0, y: 0 }, BOX)).toEqual({
      m: 7,
      l: LAYOUT,
      u: 0,
      v: 0,
      w: 1920,
      h: 1080,
    });
    expect(tapTarget(MONITOR, LAYOUT, { x: 400, y: 225 }, BOX)).toMatchObject({
      u: RELATIVE_MAX,
      v: RELATIVE_MAX,
    });
    expect(tapTarget(MONITOR, LAYOUT, { x: 200, y: 112.5 }, BOX)).toMatchObject({
      u: 32768,
      v: 32768,
    });
  });

  it('keeps a touch outside the frame on the border', () => {
    expect(tapTarget(MONITOR, LAYOUT, { x: -50, y: 900 }, BOX)).toMatchObject({
      u: 0,
      v: RELATIVE_MAX,
    });
  });

  it('does not produce a target from a point or frame that makes no sense', () => {
    expect(tapTarget(MONITOR, LAYOUT, { x: Number.NaN, y: 1 }, BOX)).toBeNull();
    expect(tapTarget(MONITOR, LAYOUT, { x: 1, y: Number.POSITIVE_INFINITY }, BOX)).toBeNull();
    expect(tapTarget(MONITOR, LAYOUT, { x: 1, y: 1 }, { width: 0, height: 225 })).toBeNull();
  });

  it('carries the monitor id, the size and the layout print the app saw, for any arrangement', () => {
    const left: ScreenMonitor = { id: 0, primary: false, width: 2880, height: 1620 };
    expect(tapTarget(left, LAYOUT, { x: 100, y: 50 }, BOX)).toMatchObject({
      m: 0,
      l: LAYOUT,
      w: 2880,
      h: 1620,
    });
  });
});

describe('ImageView', () => {
  it('starts at 1x and maps points straight through', () => {
    const view = new ImageView(400, 225);
    expect(view.toImage({ x: 120, y: 60 })).toEqual({ x: 120, y: 60 });
  });

  it('zooms around the fingers and maps the same screen point back to the image', () => {
    const view = new ImageView(400, 225);
    view.pinch(2, { x: 200, y: 100 }, 0, 0);
    expect(view.scale).toBe(2);
    expect(view.toImage({ x: 200, y: 100 })).toEqual({ x: 200, y: 100 });
    expect(view.toImage({ x: 0, y: 0 })).toEqual({ x: 100, y: 50 });
  });

  it('pinching while the fingers move keeps the image point that was between them under them', () => {
    const view = new ImageView(400, 225);
    view.pinch(2, { x: 200, y: 100 }, 0, 0);
    // O ponto da imagem sob o centro anterior dos dedos (180, 90)...
    const under = view.toImage({ x: 180, y: 90 });
    // ...os dedos afastam (1,5x) e andam 20 px à direita e 10 px para baixo: o centro novo é (200, 100).
    view.pinch(1.5, { x: 200, y: 100 }, 20, 10);
    expect(view.scale).toBe(3);
    const now = view.toImage({ x: 200, y: 100 });
    expect(now.x).toBeCloseTo(under.x, 9);
    expect(now.y).toBeCloseTo(under.y, 9);
  });

  it('an image that changes size keeps showing the same part and says so, so the page applies the new transform first', () => {
    const view = new ImageView(400, 225);
    view.pinch(2, { x: 400, y: 225 }, 0, 0);
    expect([view.panX, view.panY]).toEqual([-400, -225]);
    expect(view.resize(400, 225)).toBe(false);
    expect(view.resize(200, 112.5)).toBe(true);
    expect([view.panX, view.panY]).toEqual([-200, -112.5]);
    expect(view.size).toEqual({ width: 200, height: 112.5 });
  });

  it('never goes past the zoom limits nor leaves the frame, at any zoom', () => {
    const keep = DEFAULT_IMAGE_VIEW.keepVisiblePx;
    const view = new ImageView(400, 225);
    view.pinch(100, { x: 0, y: 0 }, 0, 0);
    expect(view.scale).toBe(MAX_ZOOM);
    view.pinch(0.001, { x: 0, y: 0 }, 0, 0);
    expect(view.scale).toBe(1);
    view.pinch(2, { x: 200, y: 100 }, 900, 900);
    expect([view.panX, view.panY]).toEqual([400 - keep, 225 - keep]);
    view.pinch(1, { x: 0, y: 0 }, -9000, -9000);
    expect([view.panX, view.panY]).toEqual([keep - 800, keep - 450]);
  });

  describe('in a frame taller than the image', () => {
    const FRAME = { left: 0, top: 0, width: 400, height: 600 };
    function framed(config = DEFAULT_IMAGE_VIEW) {
      const view = new ImageView(400, 225, config);
      view.resize(400, 225, FRAME);
      return view;
    }

    it('moves at zoom 1 into the empty part and maps a touch to the pixel under it', () => {
      const view = framed();
      expect(view.changed).toBe(false);
      view.move(30, 300);
      expect([view.scale, view.panX, view.panY]).toEqual([1, 30, 300]);
      expect(view.changed).toBe(true);
      const target = tapTarget(MONITOR, LAYOUT, view.toImage({ x: 130, y: 412.5 }), view.size);
      expect(target).toMatchObject({
        u: Math.round(RELATIVE_MAX / 4),
        v: Math.round(RELATIVE_MAX / 2),
      });
    });

    it('maps a touch to the same pixel after moving and zooming', () => {
      const view = framed();
      view.move(30, 300);
      const under = view.toImage({ x: 150, y: 400 });
      view.pinch(2, { x: 150, y: 400 }, 0, 0);
      view.move(-25, 60);
      const now = view.toImage({ x: 125, y: 460 });
      expect(now.x).toBeCloseTo(under.x, 9);
      expect(now.y).toBeCloseTo(under.y, 9);
    });

    it('tells the image from the empty part, before and after moving', () => {
      const view = framed();
      expect(view.contains({ x: 200, y: 100 })).toBe(true);
      expect(view.contains({ x: 200, y: 400 })).toBe(false);
      view.move(0, 300);
      expect(view.contains({ x: 200, y: 100 })).toBe(false);
      expect(view.contains({ x: 200, y: 400 })).toBe(true);
    });

    it('keeps a piece of the image inside the frame on every side, and how much is a parameter', () => {
      for (const keepVisiblePx of [DEFAULT_IMAGE_VIEW.keepVisiblePx, 40]) {
        const view = framed({ keepVisiblePx });
        view.move(9000, 9000);
        expect([view.panX, view.panY]).toEqual([400 - keepVisiblePx, 600 - keepVisiblePx]);
        view.move(-9000, -9000);
        expect([view.panX, view.panY]).toEqual([keepVisiblePx - 400, keepVisiblePx - 225]);
      }
    });

    it('an image that rests in the middle of the frame moves up to the same limits', () => {
      const view = new ImageView(400, 225, { keepVisiblePx: 80 });
      view.resize(400, 225, { left: -100, top: -50, width: 600, height: 325 });
      view.move(-9000, -9000);
      expect([view.panX, view.panY]).toEqual([-100 + 80 - 400, -50 + 80 - 225]);
      view.move(9000, 9000);
      expect([view.panX, view.panY]).toEqual([500 - 80, 275 - 80]);
    });

    it('a shorter frame holds the image inside, and the taller one gives its place back', () => {
      const view = framed();
      view.move(10, 400);
      expect(view.resize(400, 225, { ...FRAME, height: 225 })).toBe(true);
      expect([view.panX, view.panY]).toEqual([10, 225 - DEFAULT_IMAGE_VIEW.keepVisiblePx]);
      expect(view.resize(400, 225, FRAME)).toBe(true);
      expect([view.panX, view.panY]).toEqual([10, 400]);
    });

    it('a move made in the shorter frame replaces the old place', () => {
      const view = framed();
      view.move(0, 400);
      view.resize(400, 225, { ...FRAME, height: 225 });
      view.move(0, -100);
      view.resize(400, 225, FRAME);
      expect(view.panY).toBe(45);
    });

    it('reset brings both the zoom and the place back', () => {
      const view = framed();
      view.pinch(3, { x: 200, y: 100 }, 20, 200);
      view.reset();
      expect([view.scale, view.panX, view.panY, view.changed]).toEqual([1, 0, 0, false]);
    });
  });

  it('ignores a factor that is not a positive number', () => {
    const view = new ImageView(400, 225);
    view.pinch(Number.NaN, { x: 0, y: 0 }, 5, 5);
    view.pinch(-1, { x: 0, y: 0 }, 5, 5);
    expect(view.scale).toBe(1);
  });
});

function setup() {
  const handlers = {
    tap: vi.fn<ScreenTouchHandlers['tap']>(),
    drag: vi.fn<ScreenTouchHandlers['drag']>(),
    pinch: vi.fn<ScreenTouchHandlers['pinch']>(),
    pan: vi.fn<ScreenTouchHandlers['pan']>(),
    scroll: vi.fn<ScreenTouchHandlers['scroll']>(),
    pinchEnd: vi.fn<ScreenTouchHandlers['pinchEnd']>(),
    emptyDouble: vi.fn<ScreenTouchHandlers['emptyDouble']>(),
  };
  const clock = fakeTimers();
  let now = 0;
  const touch = new ScreenTouch(handlers, DEFAULT_SCREEN_TOUCH, clock.timers);
  const at = (ms: number) => {
    clock.advance(ms);
    now += ms;
    return now;
  };
  return { handlers, touch, at };
}

describe('ScreenTouch', () => {
  it('a short tap is a left click, sent only after the double-tap wait', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 50, 60, at(0));
    touch.up(1, at(80));
    expect(handlers.tap).not.toHaveBeenCalled();
    at(DEFAULT_SCREEN_TOUCH.doubleTapMs);
    expect(handlers.tap).toHaveBeenCalledOnce();
    expect(handlers.tap).toHaveBeenCalledWith('LEFT', 'CLICK', { x: 50, y: 60 });
  });

  it('two quick taps are one double click, never a click plus a double', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 50, 60, at(0));
    touch.up(1, at(70));
    touch.down(1, 54, 62, at(20));
    touch.up(1, at(70));
    at(1000);
    expect(handlers.tap).toHaveBeenCalledOnce();
    expect(handlers.tap).toHaveBeenCalledWith('LEFT', 'DOUBLE', { x: 54, y: 62 });
  });

  it('a second tap far from the first sends the first as a click and starts over', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 10, 10, at(0));
    touch.up(1, at(60));
    touch.down(1, 300, 200, at(60));
    expect(handlers.tap).toHaveBeenCalledWith('LEFT', 'CLICK', { x: 10, y: 10 });
    touch.up(1, at(60));
    at(1000);
    expect(handlers.tap).toHaveBeenLastCalledWith('LEFT', 'CLICK', { x: 300, y: 200 });
    expect(handlers.tap).toHaveBeenCalledTimes(2);
  });

  it('a long press without moving is a right click, and lifting afterwards does nothing more', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 80, 90, at(0));
    at(DEFAULT_SCREEN_TOUCH.longPressMs);
    expect(handlers.tap).toHaveBeenCalledWith('RIGHT', 'CLICK', { x: 80, y: 90 });
    touch.up(1, at(50));
    at(1000);
    expect(handlers.tap).toHaveBeenCalledOnce();
  });

  it('a finger that walks off is neither a click nor a right click', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 80, 90, at(0));
    touch.move(1, 140, 90);
    at(DEFAULT_SCREEN_TOUCH.longPressMs + 10);
    touch.up(1, at(10));
    at(1000);
    expect(handlers.tap).not.toHaveBeenCalled();
  });

  it('tap, then touch and hold: presses at the second touch, follows the finger, releases on lift', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.up(1, at(60));
    touch.down(1, 102, 100, at(20));
    at(DEFAULT_SCREEN_TOUCH.dragHoldMs);
    expect(handlers.tap).toHaveBeenCalledWith('LEFT', 'DOWN', { x: 102, y: 100 });
    expect(touch.dragging).toBe(true);
    touch.move(1, 160, 120);
    expect(handlers.drag).toHaveBeenLastCalledWith({ x: 160, y: 120 });
    touch.up(1, at(40));
    expect(handlers.tap).toHaveBeenLastCalledWith('LEFT', 'UP', { x: 160, y: 120 });
    expect(touch.dragging).toBe(false);
    // O primeiro toque não virou clique: o arrasto o substitui.
    expect(handlers.tap.mock.calls.filter(([, action]) => action === 'CLICK')).toHaveLength(0);
  });

  it('tap, then touch and walk: the press happens as soon as the finger leaves the slop', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.up(1, at(60));
    touch.down(1, 100, 100, at(20));
    touch.move(1, 140, 100);
    expect(handlers.tap).toHaveBeenCalledWith('LEFT', 'DOWN', { x: 100, y: 100 });
    expect(handlers.drag).toHaveBeenCalledWith({ x: 140, y: 100 });
  });

  it('a drag started by walking cancels the hold timer: a quick double tap afterwards stays a double click', () => {
    const { handlers, touch, at } = setup();
    // Toque e segundo toque que anda logo: o arrasto começa pelo dedo, antes do tempo de segurar.
    touch.down(1, 100, 100, at(0));
    touch.up(1, at(40));
    touch.down(1, 100, 100, at(20));
    touch.move(1, 140, 100);
    touch.up(1, at(30));
    expect(handlers.tap.mock.calls.map(([, action]) => action)).toEqual(['DOWN', 'UP']);
    handlers.tap.mockClear();
    // Um toque duplo rápido em seguida: o tempo de segurar do arrasto anterior não pode disparar no meio dele.
    touch.down(1, 300, 200, at(20));
    touch.up(1, at(40));
    touch.down(1, 300, 200, at(40));
    at(DEFAULT_SCREEN_TOUCH.dragHoldMs - 61);
    touch.up(1, at(20));
    at(DEFAULT_SCREEN_TOUCH.doubleTapMs + 50);
    expect(handlers.tap.mock.calls).toEqual([['LEFT', 'DOUBLE', { x: 300, y: 200 }]]);
  });

  it('a cancelled gesture in the middle of a drag releases the button', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.up(1, at(60));
    touch.down(1, 100, 100, at(20));
    touch.move(1, 150, 100);
    touch.move(1, 170, 110);
    touch.cancel();
    expect(handlers.tap).toHaveBeenLastCalledWith('LEFT', 'UP', { x: 170, y: 110 });
    expect(touch.active).toBe(false);
  });

  it('a second finger in the middle of a drag releases the button before turning into a pinch', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.up(1, at(60));
    touch.down(1, 100, 100, at(20));
    touch.move(1, 150, 100);
    touch.down(2, 200, 100, at(10));
    expect(handlers.tap).toHaveBeenLastCalledWith('LEFT', 'UP', { x: 150, y: 100 });
    expect(touch.dragging).toBe(false);
  });

  it('cancel drops a tap that was still waiting for its second touch', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 50, 50, at(0));
    touch.up(1, at(60));
    touch.cancel();
    at(1000);
    expect(handlers.tap).not.toHaveBeenCalled();
  });

  it('discardPending drops the waiting tap too (the screen changed under it)', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 50, 50, at(0));
    touch.up(1, at(60));
    touch.discardPending();
    at(1000);
    expect(handlers.tap).not.toHaveBeenCalled();
  });

  it('cancelling a pinch gesture releases no button and the next tap works', () => {
    const { handlers, touch, at } = setup();
    // Start a two-finger pinch gesture
    touch.down(1, 100, 100, at(0));
    touch.down(2, 140, 100, at(5));
    touch.move(2, 180, 100);
    // The first report never decides the gesture: the second one makes it a pinch.
    touch.move(2, 200, 100);
    expect(handlers.pinch).toHaveBeenCalled();
    // Cancel the in-progress pinch
    touch.cancel();
    // No button should be released (pinch doesn't press buttons)
    expect(handlers.tap).not.toHaveBeenCalled();
    expect(handlers.drag).not.toHaveBeenCalled();
    // Verify the next gesture (a tap) starts with clean state
    handlers.tap.mockClear();
    handlers.pinch.mockClear();
    touch.down(1, 200, 200, at(500));
    touch.up(1, at(60));
    at(DEFAULT_SCREEN_TOUCH.doubleTapMs + 50);
    expect(handlers.tap).toHaveBeenCalledOnce();
    expect(handlers.tap).toHaveBeenCalledWith('LEFT', 'CLICK', { x: 200, y: 200 });
  });

  it('cancelling a scroll gesture releases no button and the next tap works', () => {
    const { handlers, touch, at } = setup();
    // Start a two-finger scroll gesture
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 100, at(5));
    touch.move(1, 100, 140);
    touch.move(2, 160, 140);
    expect(handlers.scroll).toHaveBeenCalled();
    // Cancel the in-progress scroll
    touch.cancel();
    // No button should be released (scroll doesn't press buttons)
    expect(handlers.tap).not.toHaveBeenCalled();
    expect(handlers.drag).not.toHaveBeenCalled();
    // Verify the next gesture (a tap) starts with clean state
    handlers.tap.mockClear();
    handlers.scroll.mockClear();
    touch.down(1, 200, 200, at(500));
    touch.up(1, at(60));
    at(DEFAULT_SCREEN_TOUCH.doubleTapMs + 50);
    expect(handlers.tap).toHaveBeenCalledOnce();
    expect(handlers.tap).toHaveBeenCalledWith('LEFT', 'CLICK', { x: 200, y: 200 });
  });

  it('two fingers zoom the image and send no click', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 140, 100, at(5));
    touch.move(2, 170, 100);
    touch.move(2, 180, 100);
    expect(handlers.pinch).toHaveBeenCalledOnce();
    const [factor] = handlers.pinch.mock.calls[0];
    expect(factor).toBeCloseTo(2);
    touch.up(2, at(10));
    touch.up(1, at(10));
    at(1000);
    expect(handlers.tap).not.toHaveBeenCalled();
    expect(handlers.scroll).not.toHaveBeenCalled();
  });

  it('two fingers walking together become wheel steps instead of zoom', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 140, 100, at(5));
    touch.move(1, 100, 130);
    touch.move(2, 140, 130);
    expect(handlers.pinch).not.toHaveBeenCalled();
    expect(handlers.scroll).toHaveBeenCalled();
    const sum = handlers.scroll.mock.calls.reduce((total, [, dy]) => total + dy, 0);
    expect(sum).toBeCloseTo(30);
  });

  it('after the pinch, the finger that stays does not become a tap or a drag', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 140, 100, at(5));
    touch.up(2, at(20));
    touch.move(1, 300, 100);
    touch.up(1, at(20));
    at(1000);
    expect(handlers.tap).not.toHaveBeenCalled();
    expect(handlers.drag).not.toHaveBeenCalled();
  });

  it('a pinch right after a tap drops the tap that waited for its second touch', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.up(1, at(60));
    // Dentro da espera do toque duplo, dois dedos pousam e abrem a imagem.
    touch.down(1, 100, 100, at(40));
    touch.down(2, 140, 100, at(5));
    touch.move(2, 200, 100);
    touch.up(2, at(10));
    touch.up(1, at(10));
    at(1000);
    expect(handlers.pinch).toHaveBeenCalled();
    expect(handlers.tap).not.toHaveBeenCalled();
    expect(handlers.drag).not.toHaveBeenCalled();
  });

  it('by default two fingers moving together scroll the PC instead of moving the image', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 100, at(5));
    touch.move(1, 100, 140);
    touch.move(2, 160, 140);
    touch.up(1, at(30));
    touch.up(2, at(5));
    at(1000);
    expect(handlers.pinch).not.toHaveBeenCalled();
    const dy = handlers.scroll.mock.calls.reduce((total, [, y]) => total + y, 0);
    expect(dy).toBeCloseTo(40);
    expect(handlers.tap).not.toHaveBeenCalled();
  });

  it.each([
    ['right', 18],
    ['right', 40],
    ['left', -40],
  ])('two fingers side by side moving %s by %i px a report scroll, never zoom', (_, step) => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 100, at(5));
    // The browser reports one finger at a time: between the two, the distance seems to change.
    for (let report = 1; report <= 3; report++) {
      touch.move(1, 100 + report * step, 100);
      touch.move(2, 160 + report * step, 100);
    }
    expect(handlers.pinch).not.toHaveBeenCalled();
    const dx = handlers.scroll.mock.calls.reduce((total, [x]) => total + x, 0);
    expect(dx).toBeCloseTo(3 * step);
  });

  it('one finger moving away from a still one zooms from its second report', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 140, 100, at(5));
    touch.move(2, 170, 100);
    touch.move(2, 200, 100);
    const zoom = handlers.pinch.mock.calls.reduce((total, [factor]) => total * factor, 1);
    expect(zoom).toBeCloseTo(2.5);
    expect(handlers.scroll).not.toHaveBeenCalled();
  });

  it('by default spreading two fingers zooms, and the rest of that gesture moves the image', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 140, 100, at(5));
    touch.move(2, 200, 100);
    // Já decidido como zoom: andar juntos agora leva a imagem com os dedos, sem rolar o PC.
    touch.move(1, 100, 160);
    touch.move(2, 200, 160);
    expect(handlers.scroll).not.toHaveBeenCalled();
    const zoom = handlers.pinch.mock.calls.reduce((total, [factor]) => total * factor, 1);
    expect(zoom).toBeCloseTo(2.5);
    const dy = handlers.pinch.mock.calls.reduce((total, [, , , y]) => total + y, 0);
    expect(dy).toBeCloseTo(60);
  });

  it('a tiny tremor of two fingers neither scrolls nor zooms', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 100, at(5));
    touch.move(1, 103, 102);
    touch.move(2, 164, 101);
    expect(handlers.scroll).not.toHaveBeenCalled();
    expect(handlers.pinch).not.toHaveBeenCalled();
  });

  it('one finger on the empty part moves the image the whole way and never clicks', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 400, at(0), false);
    touch.move(1, 104, 403);
    expect(handlers.pan).not.toHaveBeenCalled();
    touch.move(1, 130, 440);
    touch.move(1, 150, 430);
    touch.up(1, at(900));
    at(1000);
    expect(handlers.pan.mock.calls).toEqual([
      [30, 40],
      [20, -10],
    ]);
    expect(handlers.tap).not.toHaveBeenCalled();
    expect(handlers.drag).not.toHaveBeenCalled();
  });

  it('taps and a long press on the empty part do nothing', () => {
    const { handlers, touch, at } = setup();
    for (const held of [40, 40, 900]) {
      touch.down(1, 100, 400, at(60), false);
      touch.up(1, at(held));
    }
    at(1000);
    expect(handlers.tap).not.toHaveBeenCalled();
    expect(handlers.pan).not.toHaveBeenCalled();
  });

  it.each([
    ['two quick taps', 100, 40, 1],
    ['taps too far apart in time', 100, DEFAULT_SCREEN_TOUCH.doubleTapMs + 1, 0],
    ['taps too far apart on the screen', 180, 40, 0],
  ])('on the empty part, %s (x %i, %i ms later)', (_, x, gap, calls) => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 400, at(0), false);
    touch.up(1, at(40));
    touch.down(1, x, 400, at(gap), false);
    touch.up(1, at(40));
    expect(handlers.emptyDouble).toHaveBeenCalledTimes(calls);
    expect(handlers.tap).not.toHaveBeenCalled();
  });

  it('a tap and then a drag on the empty part only move the image', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 400, at(0), false);
    touch.up(1, at(40));
    touch.down(1, 100, 400, at(40), false);
    touch.move(1, 100, 440);
    touch.up(1, at(40));
    expect(handlers.pan).toHaveBeenCalledExactlyOnceWith(0, 40);
    expect(handlers.emptyDouble).not.toHaveBeenCalled();
  });

  it('tells once that a pinch ended, also when it is cancelled, and never for a scroll', () => {
    const { handlers, touch, at } = setup();
    const start = () => {
      touch.down(1, 100, 100, at(500));
      touch.down(2, 160, 100, at(5));
    };
    start();
    touch.move(2, 200, 100);
    touch.move(2, 220, 100);
    expect(handlers.pinchEnd).not.toHaveBeenCalled();
    touch.up(2, at(5));
    touch.up(1, at(5));
    expect(handlers.pinchEnd).toHaveBeenCalledTimes(1);
    start();
    touch.move(2, 200, 100);
    touch.move(2, 220, 100);
    touch.cancel();
    expect(handlers.pinchEnd).toHaveBeenCalledTimes(2);
    start();
    touch.move(1, 100, 140);
    touch.move(2, 160, 140);
    touch.up(2, at(5));
    touch.up(1, at(5));
    expect(handlers.pinchEnd).toHaveBeenCalledTimes(2);
  });

  it('a touch on the empty part sends the tap that waited before the image moves under it', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 220, at(0));
    touch.up(1, at(50));
    touch.down(1, 100, 230, at(50), false);
    expect(handlers.tap.mock.calls).toEqual([['LEFT', 'CLICK', { x: 100, y: 220 }]]);
    touch.move(1, 100, 300);
    expect(handlers.pan).toHaveBeenCalledWith(0, 70);
    touch.up(1, at(50));
    at(1000);
    expect(handlers.tap).toHaveBeenCalledOnce();
  });

  it.each([
    [false, true],
    [true, false],
    [false, false],
  ])(
    'two fingers with one on the empty part move the image (on the image: %s, %s)',
    (first, second) => {
      const { handlers, touch, at } = setup();
      touch.down(1, 100, 200, at(0), first);
      touch.down(2, 160, 200, at(5), second);
      touch.move(1, 100, 240);
      touch.move(2, 160, 240);
      touch.up(1, at(30));
      touch.up(2, at(5));
      at(1000);
      const dy = handlers.pinch.mock.calls.reduce((total, [, , , y]) => total + y, 0);
      expect(dy).toBeCloseTo(40);
      expect(handlers.scroll).not.toHaveBeenCalled();
      expect(handlers.tap).not.toHaveBeenCalled();
      // The next gesture, on the image, scrolls the PC again.
      touch.down(1, 100, 100, at(500));
      touch.down(2, 160, 100, at(5));
      touch.move(1, 100, 140);
      touch.move(2, 160, 140);
      expect(handlers.scroll).toHaveBeenCalled();
    },
  );

  it('two fingers walking together in small uneven steps move the image without any zoom', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 200, at(0));
    touch.down(2, 200, 340, at(5), false);
    for (let step = 1; step <= 8; step++) {
      touch.move(1, 100, 200 + step * 8);
      touch.move(2, 200, 340 + step * 8);
    }
    expect(handlers.pinch.mock.calls.every(([factor]) => factor === 1)).toBe(true);
    const dy = handlers.pinch.mock.calls.reduce((total, [, , , y]) => total + y, 0);
    expect(dy).toBeCloseTo(64);
  });

  it('a short two-finger tap without moving is one right click between the fingers', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 120, at(10));
    touch.move(1, 103, 102);
    touch.up(1, at(40));
    expect(handlers.tap).not.toHaveBeenCalled();
    touch.up(2, at(5));
    at(1000);
    expect(handlers.tap.mock.calls).toEqual([['RIGHT', 'CLICK', { x: 130, y: 110 }]]);
    expect(handlers.scroll).not.toHaveBeenCalled();
    expect(handlers.pinch).not.toHaveBeenCalled();
  });

  it.each([
    [DEFAULT_SCREEN_TOUCH.tapMaxMs, 1],
    [DEFAULT_SCREEN_TOUCH.tapMaxMs + 1, 0],
  ])('two still fingers held for %i ms send %i right clicks', (held, clicks) => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 100, at(0));
    touch.up(1, at(held));
    touch.up(2, at(0));
    at(1000);
    expect(handlers.tap).toHaveBeenCalledTimes(clicks);
  });

  // How far each finger walks (px): together, away from each other, turning around, only one of them.
  it.each([
    ['right click', [0, 10], [0, 10], 1, 0, 0],
    ['scroll', [0, 11], [0, 11], 0, 1, 0],
    ['right click', [-6, 0], [6, 0], 1, 0, 0],
    ['zoom', [-7, 0], [7, 0], 0, 0, 1],
    ['nothing', [0, -12], [0, 12], 0, 0, 0],
    ['nothing', [0, 0], [12, 0], 0, 0, 0],
  ])('decides between %s for fingers that walk %j and %j', (_, a, b, taps, scrolls, pinches) => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 100, at(5));
    touch.move(1, 100 + a[0], 100 + a[1]);
    touch.move(2, 160 + b[0], 100 + b[1]);
    touch.up(1, at(30));
    touch.up(2, at(5));
    at(1000);
    expect(handlers.tap).toHaveBeenCalledTimes(taps);
    expect(handlers.scroll.mock.calls.length > 0).toBe(scrolls > 0);
    expect(handlers.pinch.mock.calls.length > 0).toBe(pinches > 0);
  });

  it('two fingers are no right click when one lands on the empty part, a third joins or the first already moved', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 100, at(5), false);
    touch.up(1, at(20));
    touch.up(2, at(5));

    touch.down(1, 100, 100, at(500));
    touch.down(2, 160, 100, at(5));
    touch.down(3, 220, 100, at(5));
    touch.up(1, at(20));
    touch.up(2, at(5));
    touch.up(3, at(5));

    touch.down(1, 100, 100, at(500));
    touch.move(1, 100, 130);
    touch.down(2, 160, 130, at(5));
    touch.up(1, at(20));
    touch.up(2, at(5));
    at(1000);
    expect(handlers.tap).not.toHaveBeenCalled();
  });

  it('a cancelled two-finger tap sends nothing', () => {
    const { handlers, touch, at } = setup();
    touch.down(1, 100, 100, at(0));
    touch.down(2, 160, 100, at(5));
    touch.up(1, at(20));
    touch.cancel();
    touch.up(2, at(5));
    at(1000);
    expect(handlers.tap).not.toHaveBeenCalled();
  });
});
