import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ScreenPageZoomBadge } from './screen-page-zoom-badge';

function setup(locale = 'en-US') {
  const sources = {
    pinchTick: signal(0),
    scale: signal(1),
    zoomBadgeMs: signal(500),
    locale,
  };
  const badge = TestBed.runInInjectionContext(() => {
    const created = new ScreenPageZoomBadge(sources);
    created.watchPinch();
    return created;
  });
  TestBed.tick();
  const pinch = (scale: number) => {
    sources.scale.set(scale);
    sources.pinchTick.update((tick) => tick + 1);
    TestBed.tick();
  };
  return { sources, badge, pinch };
}

describe('ScreenPageZoomBadge', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stays hidden until the first pinch, even when the scale changes', () => {
    const { sources, badge } = setup();
    sources.scale.set(2);
    TestBed.tick();
    expect(badge.text()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the current scale with one decimal in the given locale', () => {
    const english = setup();
    english.pinch(2);
    expect(english.badge.text()).toBe('2.0x');
    english.sources.scale.set(2.46);
    expect(english.badge.text()).toBe('2.5x');

    const portuguese = setup('pt-BR');
    portuguese.pinch(1.5);
    expect(portuguese.badge.text()).toBe('1,5x');
  });

  it('hides zoomBadgeMs after the last pinch move', () => {
    const { badge, pinch } = setup();
    pinch(1.5);
    vi.advanceTimersByTime(400);
    pinch(2);
    vi.advanceTimersByTime(499);
    expect(badge.text()).toBe('2.0x');
    vi.advanceTimersByTime(1);
    expect(badge.text()).toBeNull();
  });

  it('uses a new duration only from the next pinch move', () => {
    const { sources, badge, pinch } = setup();
    pinch(1.5);
    vi.advanceTimersByTime(400);
    sources.zoomBadgeMs.set(1_000);
    TestBed.tick();
    vi.advanceTimersByTime(100);
    expect(badge.text()).toBeNull();

    pinch(2);
    vi.advanceTimersByTime(999);
    expect(badge.text()).toBe('2.0x');
    vi.advanceTimersByTime(1);
    expect(badge.text()).toBeNull();
  });

  it('drops the pending timer when destroyed', () => {
    const { badge, pinch } = setup();
    pinch(2);
    expect(vi.getTimerCount()).toBe(1);
    badge.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});
