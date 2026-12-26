import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { InView, prefersCalm } from './in-view';

@Component({ selector: 'app-in-view-host', template: '', providers: [InView] })
class Host {
  readonly view = inject(InView);
}

type Notify = (entries: { isIntersecting: boolean }[]) => void;

let notify: Notify;
let options: IntersectionObserverInit | undefined;
const observe = vi.fn();
const disconnect = vi.fn();

function stubObserver() {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: Notify, init?: IntersectionObserverInit) {
        notify = callback;
        options = init;
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
}

function render() {
  const fixture = TestBed.createComponent(Host);
  const element = fixture.nativeElement as HTMLElement;
  const view = fixture.componentInstance.view;
  const show = (...states: boolean[]) =>
    notify(states.map((isIntersecting) => ({ isIntersecting })));
  return { fixture, element, view, show };
}

beforeEach(() => {
  vi.useFakeTimers();
  observe.mockClear();
  disconnect.mockClear();
  stubObserver();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('prefersCalm', () => {
  it('is false where the browser cannot answer media queries', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(prefersCalm()).toBe(false);
  });

  it.each([true, false])('follows the reduced motion query when it matches: %s', (matches) => {
    const matchMedia = vi.fn(() => ({ matches }));
    vi.stubGlobal('matchMedia', matchMedia);
    expect(prefersCalm()).toBe(matches);
    expect(matchMedia).toHaveBeenCalledWith('(prefers-reduced-motion: reduce)');
  });
});

describe('InView', () => {
  it('watches its element against the central band of the window', () => {
    const { element, view } = render();
    expect(observe).toHaveBeenCalledWith(element);
    expect(options).toEqual({ rootMargin: '-35% 0px' });
    expect(view.visible()).toBe(false);
  });

  it('keeps the class and the signal on the last entry of a batch', () => {
    const { element, view, show } = render();
    show(false, true);
    expect(view.visible()).toBe(true);
    expect(element.classList.contains('in-view')).toBe(true);
    show(true, false);
    expect(view.visible()).toBe(false);
    expect(element.classList.contains('in-view')).toBe(false);
  });

  it('runs the first step only after a whole interval', () => {
    const { view, show } = render();
    const step = vi.fn();
    view.demo(step);
    show(true);
    vi.advanceTimersByTime(799);
    expect(step).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('does not stack timers when told it is in view again', () => {
    const { view, show } = render();
    const step = vi.fn();
    view.demo(step);
    show(true);
    show(true);
    vi.advanceTimersByTime(800);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it('stays quiet in view when there are no steps', () => {
    const { view, show } = render();
    view.demo();
    const interval = vi.spyOn(globalThis, 'setInterval');
    show(true);
    expect(view.live()).toBeNull();
    expect(interval).not.toHaveBeenCalled();
    interval.mockRestore();
  });

  it('does not start on a cancelled pointer while out of view', () => {
    const { element, view } = render();
    const step = vi.fn();
    view.demo(step);
    element.dispatchEvent(new Event('pointerdown'));
    element.dispatchEvent(new Event('pointercancel'));
    vi.advanceTimersByTime(5000);
    expect(step).not.toHaveBeenCalled();
    expect(view.live()).toBeNull();
  });

  it.each(['pointerup', 'keydown'])('does not present itself again after %s', (gesture) => {
    const { element, view, show } = render();
    const step = vi.fn();
    view.demo(step);
    show(true);
    element.dispatchEvent(new Event(gesture));
    show(false);
    show(true);
    element.dispatchEvent(new Event('pointercancel'));
    vi.advanceTimersByTime(5000);
    expect(step).not.toHaveBeenCalled();
    expect(view.live()).toBeNull();
  });

  it('stops the timer and the observer when destroyed', () => {
    const { fixture, view, show } = render();
    const step = vi.fn();
    view.demo(step);
    show(true);
    fixture.destroy();
    vi.advanceTimersByTime(5000);
    expect(step).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('counts as visible where there is no IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const { fixture, view } = render();
    expect(view.visible()).toBe(true);
    expect(observe).not.toHaveBeenCalled();
    expect(() => fixture.destroy()).not.toThrow();
  });
});
