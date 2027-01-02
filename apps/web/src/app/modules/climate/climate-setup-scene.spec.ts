import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PrefersReducedMotion } from '../../shared/ui/prefers-reduced-motion';
import { ClimateSetupScene, type SetupScene } from './climate-setup-scene';

describe('ClimateSetupScene', () => {
  const reduced = signal(false);
  let fixture: ComponentFixture<ClimateSetupScene>;
  let el: HTMLElement;
  const has = (selector: string) => el.querySelector(selector) !== null;
  const pressed = () => el.querySelector('.press')?.textContent?.trim();
  const reached = () => [...el.classList].filter((name) => /^b\d$/.test(name)).length;

  async function wait(ms: number) {
    await vi.advanceTimersByTimeAsync(ms);
    fixture.detectChanges();
  }
  function draw(scene: SetupScene, inputs: { missing?: boolean; refused?: boolean } = {}) {
    fixture = TestBed.createComponent(ClimateSetupScene);
    el = fixture.nativeElement;
    for (const [name, value] of Object.entries({ scene, ...inputs }))
      fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    reduced.set(false);
    TestBed.configureTestingModule({
      providers: [{ provide: PrefersReducedMotion, useValue: { reduced } }],
    });
  });
  afterEach(() => vi.useRealTimers());

  it('is only a picture: nothing of it is read or takes the focus', () => {
    draw('app');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(has('button, a, input, [tabindex]')).toBe(false);
  });

  it('plays what to touch in order, and starts again after the end', async () => {
    draw('app');
    expect([reached(), has('.finger.on')]).toEqual([0, false]);
    await wait(700);
    expect([reached(), has('.finger.on')]).toEqual([1, true]);
    for (const ms of [1700, 1100, 1100]) await wait(ms);
    expect([reached(), pressed()]).toEqual([4, 'Aceitar']);
    await wait(1200);
    expect([reached(), has('.finger.on')]).toEqual([5, false]);
    await wait(2600);
    expect(reached()).toBe(0);
  });

  it('starts at the terms when they were not accepted', () => {
    draw('app', { missing: true });
    expect(reached()).toBe(2);
    expect(el.classList).toContain('missing');
  });

  it('with reduced motion shows the end at once and stays there', async () => {
    reduced.set(true);
    draw('app');
    expect(reached()).toBe(5);
    await wait(20_000);
    expect(reached()).toBe(5);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('starts from the beginning in another drawing, and stops with the page', async () => {
    draw('app');
    await wait(700);
    fixture.componentRef.setInput('scene', 'site');
    fixture.detectChanges();
    expect([reached(), el.dataset['scene']]).toEqual([0, 'site']);
    await wait(700);
    expect(reached()).toBe(1);
    fixture.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('numbers what to touch on the site, and lights the present one', async () => {
    draw('site');
    const numbers = () =>
      [...el.querySelectorAll('.order')].map((node) => node.textContent?.trim());
    expect(numbers()).toEqual(['1', '2', '3']);
    await wait(700);
    await wait(1900);
    expect(el.querySelector('.order.now')?.textContent?.trim()).toBe('2');
    draw('create');
    expect(numbers()).toEqual(['1', '2', '3', '4']);
  });

  it('stays still where there is nothing to touch', async () => {
    for (const scene of ['brand', 'link', 'done'] as const) {
      draw(scene);
      await wait(10_000);
      expect([scene, reached(), has('.finger.on')]).toEqual([scene, 0, false]);
      fixture.destroy();
    }
  });

  it('says in red that the token was refused, and celebrates the end', () => {
    draw('link');
    expect(has('.bad')).toBe(false);
    fixture.componentRef.setInput('refused', true);
    fixture.detectChanges();
    expect([has('.bad'), el.classList.contains('refused')]).toEqual([true, true]);
    expect(has('.bit')).toBe(false);
    draw('done');
    expect(el.querySelectorAll('.bit')).toHaveLength(18);
  });
});
