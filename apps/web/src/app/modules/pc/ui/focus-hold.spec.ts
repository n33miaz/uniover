import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FocusHold } from './focus-hold';

describe('FocusHold', () => {
  let hold: FocusHold;

  const lift = (type = 'pointerup') => window.dispatchEvent(new Event(type));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    hold = new FocusHold(document);
  });

  afterEach(() => {
    hold.release();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('is idle until started', () => {
    expect(hold.active).toBe(false);
  });

  for (const type of ['pointerup', 'pointercancel']) {
    it(`stays held through ${type} and releases on the next task`, () => {
      hold.start();

      lift(type);
      expect(hold.active).toBe(true);

      vi.runAllTimers();
      expect(hold.active).toBe(false);
    });
  }

  it('listens once in the capture phase however many times it is started', () => {
    const add = vi.spyOn(window, 'addEventListener');

    hold.start();
    hold.start();

    expect(add.mock.calls).toEqual([
      ['pointerup', expect.any(Function), true],
      ['pointercancel', expect.any(Function), true],
    ]);
  });

  it('sees a lift that the target stops from bubbling', () => {
    const key = document.body.appendChild(document.createElement('button'));
    key.addEventListener('pointerup', (event) => event.stopPropagation());
    hold.start();

    key.dispatchEvent(new Event('pointerup', { bubbles: true }));
    vi.runAllTimers();
    key.remove();

    expect(hold.active).toBe(false);
  });

  it('schedules a single release when both end events arrive', () => {
    hold.start();

    lift('pointerup');
    lift('pointercancel');

    expect(vi.getTimerCount()).toBe(1);
  });

  it('drops the hold and both listeners on an explicit release', () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    hold.start();

    hold.release();
    lift();

    expect(hold.active).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(remove.mock.calls).toEqual([
      ['pointerup', expect.any(Function), true],
      ['pointercancel', expect.any(Function), true],
    ]);
  });

  it('can hold again after a release', () => {
    hold.start();
    hold.release();

    hold.start();
    expect(hold.active).toBe(true);

    lift();
    vi.runAllTimers();
    expect(hold.active).toBe(false);
  });

  it('holds and releases on a document without a window', () => {
    const detached = new FocusHold(document.implementation.createHTMLDocument());

    detached.start();
    expect(detached.active).toBe(true);

    detached.release();
    expect(detached.active).toBe(false);
  });
});
