import { DEFAULT_PAD_GESTURE, LONG_PRESS_MS } from './pad-gesture';
import { setup } from './pad-gesture-test-kit';

const { slopPx, tapMaxMs } = DEFAULT_PAD_GESTURE;

describe('PadGesture: the start of a movement', () => {
  it('is told once, before the first step, when the finger leaves the tremor of a tap', () => {
    const { gesture, handlers } = setup();
    gesture.down(1, 100, 100, 0);
    gesture.move(1, 100 + slopPx, 100, 10);
    expect(handlers.moveStart).not.toHaveBeenCalled();
    gesture.move(1, 100 + slopPx + 1, 100, 20);
    gesture.move(1, 160, 100, 30);
    expect(handlers.moveStart).toHaveBeenCalledOnce();
    expect(handlers.moveStart.mock.invocationCallOrder[0]).toBeLessThan(
      handlers.move.mock.invocationCallOrder[0],
    );
    gesture.up(1, 40);
    gesture.down(1, 100, 100, 1_000);
    gesture.move(1, 160, 100, 1_010);
    expect(handlers.moveStart).toHaveBeenCalledTimes(2);
  });

  it('is not told by a tap, a double tap or a tap of two fingers', () => {
    const { gesture, handlers } = setup();
    for (const at of [0, 100]) {
      gesture.down(1, 100, 100, at);
      gesture.move(1, 102, 101, at + 5);
      gesture.up(1, at + 50);
    }
    gesture.down(1, 100, 100, 1_000);
    gesture.down(2, 150, 100, 1_005);
    gesture.up(1, 1_050);
    gesture.up(2, 1_000 + tapMaxMs - 1);
    expect(handlers.tap).toHaveBeenCalledTimes(3);
    expect(handlers.moveStart).not.toHaveBeenCalled();
  });

  it('a still press does not tell it; dragging what it holds does', () => {
    const { gesture, handlers, clock } = setup();
    gesture.down(1, 100, 100, 0);
    clock.advance(LONG_PRESS_MS);
    expect(handlers.dragStart).toHaveBeenCalledOnce();
    expect(handlers.moveStart).not.toHaveBeenCalled();
    gesture.move(1, 140, 100, LONG_PRESS_MS + 10);
    expect(handlers.moveStart).toHaveBeenCalledOnce();
  });

  it('two fingers that scroll and two that pinch tell it', () => {
    const { gesture, handlers } = setup();
    gesture.configure({ pinchZoom: true });
    gesture.down(1, 100, 100, 0);
    gesture.down(2, 160, 100, 1);
    gesture.move(1, 100, 140, 10);
    gesture.move(2, 160, 140, 11);
    expect(handlers.scroll).toHaveBeenCalled();
    expect(handlers.moveStart).toHaveBeenCalledOnce();
    gesture.up(1, 20);
    gesture.up(2, 21);

    gesture.down(1, 150, 100, 1_000);
    gesture.down(2, 250, 100, 1_001);
    for (let step = 10; step <= 60; step += 10) {
      gesture.move(1, 150 - step, 100, 1_000 + step);
      gesture.move(2, 250 + step, 100, 1_000 + step);
    }
    expect(handlers.zoom).toHaveBeenCalled();
    expect(handlers.moveStart).toHaveBeenCalledTimes(2);
  });

  it('three fingers that slide tell it once; a finger that leaves a still tap of three does not', () => {
    const { gesture, handlers } = setup();
    gesture.configure({ threeFingerGestures: true });
    const xs = [100, 150, 200];
    xs.forEach((x, id) => gesture.down(id, x, 100, id));
    gesture.up(0, 50);
    gesture.move(1, 150, 101, 60);
    expect(handlers.moveStart).not.toHaveBeenCalled();
    gesture.up(1, 70);
    gesture.up(2, 71);

    xs.forEach((x, id) => gesture.down(id, x, 100, 1_000 + id));
    for (const dx of [40, 90]) xs.forEach((x, id) => gesture.move(id, x + dx, 100, 1_020 + dx));
    expect(handlers.threeFingerSwipe).toHaveBeenCalledOnce();
    expect(handlers.moveStart).toHaveBeenCalledOnce();
  });
});
