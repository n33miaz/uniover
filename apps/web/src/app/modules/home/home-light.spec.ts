import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import { HOME_LIGHT_REST_MS, HomeLight } from './home-light';
import { homeKit } from './home-page-test-kit';

describe('the light around the card of the home', () => {
  const reduced = signal(false);
  let kit: ReturnType<typeof homeKit>;

  beforeEach(() => {
    localStorage.clear();
    reduced.set(false);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-18T09:30:00') });
    kit = homeKit([{ provide: PrefersReducedMotion, useValue: { reduced } }]);
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  const lit = (el: HTMLElement) => el.querySelectorAll('.ui-sweep').length;
  const end = (el: HTMLElement) =>
    el
      .querySelector('.ui-sweep')!
      .dispatchEvent(Object.assign(new Event('animationend'), { animationName: 'ring-sweep-out' }));

  it('rests for five minutes', () => {
    expect(HOME_LIGHT_REST_MS).toBe(5 * 60_000);
  });

  it('the light laps once, and not again before 5 minutes, with card changes and return from another screen', async () => {
    const home = await kit.open();
    expect(home.el.querySelectorAll('article.current .ui-sweep.sweep')).toHaveLength(1);
    end(home.el);
    await home.settled();
    expect(lit(home.el)).toBe(0);

    await home.tap('training');
    expect(lit(home.el)).toBe(0);
    home.fixture.destroy();
    vi.advanceTimersByTime(HOME_LIGHT_REST_MS - 1);
    const back = await kit.open();
    expect(lit(back.el)).toBe(0);
    await back.tap('tv');
    expect(lit(back.el)).toBe(0);

    vi.advanceTimersByTime(1);
    // Time alone lights nothing: a card has to change.
    await back.settled();
    expect(lit(back.el)).toBe(0);
    await back.tap('videos');
    expect(back.el.querySelectorAll('article.current .ui-sweep.sweep')).toHaveLength(1);
  });

  it('a light that has just begun goes with the card that takes the first place', async () => {
    kit.setPc(null);
    kit.refresh.mockReturnValue(new Promise(() => undefined));
    const home = await kit.open();
    expect(home.el.querySelector('[data-module="tv"] .ui-sweep')).not.toBeNull();
    kit.setPc(false);
    await home.settled();
    expect(home.current()).toBe('connect-pc');
    expect(lit(home.el)).toBe(1);
    expect(home.el.querySelector('article.current .ui-sweep')).not.toBeNull();
  });

  it('a page that loads again keeps the rest', () => {
    expect(TestBed.inject(HomeLight).take()).toBe(true);
    TestBed.resetTestingModule();
    expect(TestBed.inject(HomeLight).take()).toBe(false);
  });

  it('a clock that went back does not hold the light for longer than the rest', () => {
    expect(TestBed.inject(HomeLight).take()).toBe(true);
    vi.setSystemTime(new Date('2026-10-17T09:30:00'));
    expect(TestBed.inject(HomeLight).take()).toBe(true);
  });

  it('reduced motion: no light', async () => {
    reduced.set(true);
    const home = await kit.open();
    await home.tap('training');
    expect(lit(home.el)).toBe(0);
  });
});
