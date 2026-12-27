import { signal } from '@angular/core';
import { keepAboveKeyboard } from './mouse-page-lift';

function box(values: Partial<DOMRect>): HTMLElement {
  const element = document.createElement('div');
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(values as DOMRect);
  return element;
}

/** A 800 px window whose phone keyboard takes the lowest 300 px. */
function setup({ echoTop = 400 } = {}) {
  const frames: FrameRequestCallback[] = [];
  const viewport = Object.assign(new EventTarget(), { height: 500, offsetTop: 0 });
  const win = Object.assign(new EventTarget(), {
    innerHeight: 800,
    visualViewport: viewport,
    requestAnimationFrame: vi.fn((callback: FrameRequestCallback) => frames.push(callback)),
    cancelAnimationFrame: vi.fn(),
  });
  const host = document.createElement('div');
  const echo = box({ top: echoTop });
  echo.className = 'echo';
  host.append(echo);
  const lift = signal(0);
  const stop = keepAboveKeyboard({
    win: win as unknown as Window,
    host,
    pad: () => document.createElement('div'),
    bar: box({ bottom: 620 }),
    lift,
  });
  const paint = () => frames.splice(0).forEach((frame) => frame(0));
  return { win, viewport, lift, stop, paint };
}

describe('keepAboveKeyboard', () => {
  it('raises the bar by what the keyboard covers', () => {
    const { lift, paint } = setup();
    paint();
    expect(lift()).toBe(120);
  });

  it('raises no further than the echo of the typed text can go', () => {
    const { lift, paint } = setup({ echoTop: 50 });
    paint();
    expect(lift()).toBe(50);
  });

  it('asks for one frame however many changes arrive before it', () => {
    const { win, viewport } = setup();
    win.dispatchEvent(new Event('resize'));
    viewport.dispatchEvent(new Event('scroll'));
    expect(win.requestAnimationFrame).toHaveBeenCalledTimes(1);
  });

  it('drops the pending frame, the lift and the listeners when it stops', () => {
    const { win, viewport, lift, stop, paint } = setup();
    paint();
    win.dispatchEvent(new Event('resize'));
    stop();
    expect(win.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    expect(lift()).toBe(0);
    win.dispatchEvent(new Event('resize'));
    viewport.dispatchEvent(new Event('resize'));
    expect(win.requestAnimationFrame).toHaveBeenCalledTimes(2);
  });

  it('does nothing without a window', () => {
    const lift = signal(0);
    const pad = vi.fn(() => document.createElement('div'));
    keepAboveKeyboard({ win: null, host: box({}), pad, bar: box({}), lift })();
    expect(pad).not.toHaveBeenCalled();
    expect(lift()).toBe(0);
  });
});
