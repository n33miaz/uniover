import type { DestroyRef } from '@angular/core';
import { PC_LANDSCAPE_QUERY, landscapeWatch } from './pc-landscape';

/** A `matchMedia` list the test drives by hand: jsdom has none of its own. */
class FakeMediaList {
  readonly listeners = new Set<(event: MediaQueryListEvent) => void>();
  constructor(public matches: boolean) {}
  addEventListener(_type: 'change', listener: (event: MediaQueryListEvent) => void): void {
    this.listeners.add(listener);
  }
  removeEventListener(_type: 'change', listener: (event: MediaQueryListEvent) => void): void {
    this.listeners.delete(listener);
  }
  turn(matches: boolean): void {
    this.matches = matches;
    for (const listener of this.listeners) listener({ matches } as MediaQueryListEvent);
  }
}

function setup(initial: boolean) {
  const media = new FakeMediaList(initial);
  const matchMedia = vi.fn(() => media);
  const doc = { defaultView: { matchMedia } } as unknown as Document;
  const teardown: (() => void)[] = [];
  const destroy = { onDestroy: (fn: () => void) => teardown.push(fn) } as unknown as DestroyRef;
  return { media, matchMedia, doc, destroy, teardown };
}

describe('landscapeWatch', () => {
  it('starts from the current orientation, asking the sideways-phone query', () => {
    const { doc, destroy, matchMedia } = setup(true);
    expect(landscapeWatch(doc, destroy)()).toBe(true);
    expect(matchMedia).toHaveBeenCalledWith(PC_LANDSCAPE_QUERY);
  });

  it('follows the phone turning sideways and back', () => {
    const { doc, destroy, media } = setup(false);
    const sideways = landscapeWatch(doc, destroy, '(orientation: landscape)');
    expect(sideways()).toBe(false);
    media.turn(true);
    expect(sideways()).toBe(true);
    media.turn(false);
    expect(sideways()).toBe(false);
  });

  it('stops listening when its owner is destroyed', () => {
    const { doc, destroy, media, teardown } = setup(false);
    const sideways = landscapeWatch(doc, destroy);
    expect(media.listeners.size).toBe(1);
    teardown.forEach((fn) => fn());
    expect(media.listeners.size).toBe(0);
    media.turn(true);
    expect(sideways()).toBe(false);
  });

  it('stays upright without matchMedia', () => {
    const doc = { defaultView: {} } as unknown as Document;
    const destroy = { onDestroy: vi.fn() } as unknown as DestroyRef;
    expect(landscapeWatch(doc, destroy)()).toBe(false);
  });
});
