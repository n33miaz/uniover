// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import { drawnAt, glide, slideFrom, slideRow, stopSlide } from './home-slide';

const timing = { duration: 200, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' };

function elementWithAnimate() {
  const element = document.createElement('div');
  const cancel = vi.fn();
  const animation = { cancel } as unknown as Animation;
  const animate = vi.fn(() => animation);
  Object.defineProperty(element, 'animate', { configurable: true, value: animate });
  return { element, animate, animation, cancel };
}

describe('home slide helpers', () => {
  it('drawnAt returns the element left edge', () => {
    const element = document.createElement('div');
    element.getBoundingClientRect = () => ({ left: 37 }) as DOMRect;

    expect(drawnAt(element)).toBe(37);
  });

  it('starts a base-duration horizontal slide', () => {
    const { element, animate } = elementWithAnimate();
    element.getBoundingClientRect = () => ({ left: 25 }) as DOMRect;

    slideFrom(element, 55, 'base');

    expect(animate).toHaveBeenCalledExactlyOnceWith(
      [{ translate: '30px 0' }, { translate: '0 0' }],
      timing,
    );
  });

  it('starts a slow-duration horizontal slide', () => {
    const { element, animate } = elementWithAnimate();
    element.getBoundingClientRect = () => ({ left: 25 }) as DOMRect;

    slideFrom(element, 55, 'slow');

    expect(animate).toHaveBeenCalledExactlyOnceWith(
      [{ translate: '30px 0' }, { translate: '0 0' }],
      { duration: 360, easing: timing.easing },
    );
  });

  it('skips offsets smaller than one pixel', () => {
    const { element, animate } = elementWithAnimate();
    element.getBoundingClientRect = () => ({ left: 25 }) as DOMRect;

    slideFrom(element, 25.9, 'base');

    expect(animate).not.toHaveBeenCalled();
  });

  it('skips when the element cannot animate', () => {
    const element = document.createElement('div');
    Object.defineProperty(element, 'animate', { configurable: true, value: undefined });

    expect(() => slideFrom(element, 25, 'base')).not.toThrow();
  });

  it('cancels a previous slide before starting a new one', () => {
    const { element, animate, cancel } = elementWithAnimate();
    element.getBoundingClientRect = () => ({ left: 25 }) as DOMRect;

    slideFrom(element, 55, 'base');
    slideFrom(element, 75, 'base');

    expect(cancel).toHaveBeenCalledOnce();
    expect(animate).toHaveBeenCalledTimes(2);
  });

  it('stopSlide cancels an active animation', () => {
    const { element, cancel } = elementWithAnimate();
    element.getBoundingClientRect = () => ({ left: 25 }) as DOMRect;
    slideFrom(element, 55, 'base');

    stopSlide(element);

    expect(cancel).toHaveBeenCalledOnce();
  });

  it('stopSlide is safe after it has already stopped a slide', () => {
    const { element, cancel } = elementWithAnimate();
    element.getBoundingClientRect = () => ({ left: 25 }) as DOMRect;
    slideFrom(element, 55, 'base');

    stopSlide(element);
    stopSlide(element);

    expect(cancel).toHaveBeenCalledOnce();
  });

  it('stopSlide is safe for an element without a running slide', () => {
    expect(() => stopSlide(document.createElement('div'))).not.toThrow();
  });

  it('glide animates from and to translate keyframes', () => {
    const { element, animate } = elementWithAnimate();

    const result = glide(element, '20px 0', '0 0');

    expect(animate).toHaveBeenCalledExactlyOnceWith(
      [{ translate: '20px 0' }, { translate: '0 0' }],
      timing,
    );
    expect(result).not.toBeNull();
  });

  it('glide returns null when the element cannot animate', () => {
    const element = document.createElement('div');
    Object.defineProperty(element, 'animate', { configurable: true, value: undefined });

    expect(glide(element, '20px 0', '0 0')).toBeNull();
  });

  it('slideRow animates each direct child from the old row offset', () => {
    const row = document.createElement('div');
    Object.defineProperty(row, 'offsetTop', { configurable: true, value: 100 });
    const first = document.createElement('span');
    const second = document.createElement('span');
    const firstAnimate = vi.fn();
    const secondAnimate = vi.fn();
    first.animate = firstAnimate;
    second.animate = secondAnimate;
    row.append(first, second);

    slideRow(row, 70);

    expect(firstAnimate).toHaveBeenCalledExactlyOnceWith(
      [{ transform: 'translateY(-30px)' }, { transform: 'none' }],
      timing,
    );
    expect(secondAnimate).toHaveBeenCalledExactlyOnceWith(
      [{ transform: 'translateY(-30px)' }, { transform: 'none' }],
      timing,
    );
  });

  it('slideRow does nothing when from is undefined', () => {
    const row = document.createElement('div');
    const child = document.createElement('span');
    const animate = vi.fn();
    child.animate = animate;
    row.append(child);

    slideRow(row, undefined);

    expect(animate).not.toHaveBeenCalled();
  });

  it('slideRow does nothing when from equals the row offset', () => {
    const row = document.createElement('div');
    Object.defineProperty(row, 'offsetTop', { configurable: true, value: 100 });
    const child = document.createElement('span');
    const animate = vi.fn();
    child.animate = animate;
    row.append(child);

    slideRow(row, 100);

    expect(animate).not.toHaveBeenCalled();
  });
});
