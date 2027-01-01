import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BRAND_GEAR, BRAND_GEAR_TURN, BRAND_STATE_MOTION } from '../../core/brand/brand-state';
import { BrandGear } from './brand-gear';

@Component({
  imports: [BrandGear],
  template: `<app-brand-gear><span class="glyph"></span></app-brand-gear>`,
})
class Host {}

describe('BrandGear', () => {
  afterEach(() => vi.useRealTimers());

  it('projects the icon and turns once per touch, then rests', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const gear: HTMLElement = fixture.nativeElement.querySelector('app-brand-gear');
    const turnMs = TestBed.inject(BRAND_STATE_MOTION).turnMs;

    expect(gear.querySelector('.glyph')).not.toBeNull();
    expect(gear.classList.contains('fx')).toBe(false);

    gear.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(0);
    fixture.detectChanges();
    expect(gear.classList.contains('fx')).toBe(true);
    expect(gear.style.getPropertyValue('--brand-turn-ms')).toBe(`${turnMs}ms`);

    vi.advanceTimersByTime(turnMs);
    fixture.detectChanges();
    expect(gear.classList.contains('fx')).toBe(false);
  });

  it('restarts the turn on a second touch and clears its timer on destroy', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const gear: HTMLElement = fixture.nativeElement.querySelector('app-brand-gear');

    const turnMs = TestBed.inject(BRAND_STATE_MOTION).turnMs;

    gear.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(100);
    gear.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(0);
    fixture.detectChanges();
    expect(gear.classList.contains('fx')).toBe(true);
    // Passado o fim que o primeiro toque marcaria, o giro do segundo toque continua.
    vi.advanceTimersByTime(turnMs - 50);
    fixture.detectChanges();
    expect(gear.classList.contains('fx')).toBe(true);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    fixture.destroy();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('BrandGear inside its link', () => {
  afterEach(() => vi.useRealTimers());

  @Component({
    imports: [BrandGear],
    template: `<a href="/ajustes"><app-brand-gear /></a>`,
  })
  class LinkHost {}

  const render = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fixture = TestBed.createComponent(LinkHost);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const link = root.querySelector('a')!;
    const gear = root.querySelector('app-brand-gear')!;
    const press = (key: string, repeat = false) => {
      // O foco mora no link: a tecla nasce nele e nunca desce até a engrenagem.
      link.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true }));
      vi.advanceTimersByTime(0);
      fixture.detectChanges();
    };
    return { fixture, gear, press };
  };

  it('turns on Enter and on Space pressed on the link, and on no other key', () => {
    const { fixture, gear, press } = render();
    const turnMs = TestBed.inject(BRAND_STATE_MOTION).turnMs;
    press('Tab');
    expect(gear.classList.contains('fx')).toBe(false);
    for (const key of ['Enter', ' ']) {
      press(key);
      expect(gear.classList.contains('fx'), key).toBe(true);
      vi.advanceTimersByTime(turnMs);
      fixture.detectChanges();
      expect(gear.classList.contains('fx'), key).toBe(false);
    }
  });

  it('does not restart the turn while the key is held, and stops listening when it leaves', () => {
    const { fixture, gear, press } = render();
    press('Enter', true);
    expect(gear.classList.contains('fx')).toBe(false);
    fixture.destroy();
    press('Enter');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('BrandGear soft background', () => {
  const styles = (): string =>
    (BrandGear as unknown as { ɵcmp: { styles: string[] } }).ɵcmp.styles.join('');

  it('fades a round background in and out in the approved times, set by the motion token', () => {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const gear: HTMLElement = fixture.nativeElement.querySelector('app-brand-gear');
    expect(gear.style.getPropertyValue('--brand-glow-in-ms')).toBe('140ms');
    expect(gear.style.getPropertyValue('--brand-glow-out-ms')).toBe('900ms');
    expect(styles()).toMatch(/border-radius:\s*50%/);
    expect(styles()).toContain('cubic-bezier(0.22, 0.8, 0.24, 1)');
  });

  it('uses synthetic motion-token timings for host variables and the tap timer', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    @Component({
      imports: [BrandGear],
      providers: [
        {
          provide: BRAND_STATE_MOTION,
          useValue: { fadeMs: 17, spinMs: 23, turnMs: 310, glowInMs: 41, glowOutMs: 73 },
        },
      ],
      template: `<app-brand-gear />`,
    })
    class SyntheticMotionHost {}

    const fixture = TestBed.createComponent(SyntheticMotionHost);
    fixture.detectChanges();
    const gear: HTMLElement = fixture.nativeElement.querySelector('app-brand-gear');

    expect(gear.style.getPropertyValue('--brand-turn-ms')).toBe('310ms');
    expect(gear.style.getPropertyValue('--brand-glow-in-ms')).toBe('41ms');
    expect(gear.style.getPropertyValue('--brand-glow-out-ms')).toBe('73ms');

    gear.dispatchEvent(new Event('pointerdown'));
    vi.advanceTimersByTime(0);
    fixture.detectChanges();
    expect(gear.classList.contains('fx')).toBe(true);
    vi.advanceTimersByTime(309);
    fixture.detectChanges();
    expect(gear.classList.contains('fx')).toBe(true);
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(gear.classList.contains('fx')).toBe(false);
  });
});

describe('BrandGear inside a button', () => {
  afterEach(() => vi.useRealTimers());

  @Component({
    imports: [BrandGear],
    template: `<button type="button"><app-brand-gear /></button>`,
  })
  class ButtonHost {}

  it('turns on Enter and Space from the button, but ignores repeat and other keys', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fixture = TestBed.createComponent(ButtonHost);
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button') as HTMLButtonElement;
    const gear = fixture.nativeElement.querySelector('app-brand-gear') as HTMLElement;
    const turnMs = TestBed.inject(BRAND_STATE_MOTION).turnMs;
    const press = (key: string, repeat = false) => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true }));
      vi.advanceTimersByTime(0);
      fixture.detectChanges();
    };

    press('Enter', true);
    expect(gear.classList.contains('fx')).toBe(false);
    press('Escape');
    expect(gear.classList.contains('fx')).toBe(false);

    for (const key of ['Enter', ' ']) {
      press(key);
      expect(gear.classList.contains('fx'), key).toBe(true);
      vi.advanceTimersByTime(turnMs);
      fixture.detectChanges();
      expect(gear.classList.contains('fx'), key).toBe(false);
    }
  });
});

describe('BrandGear pointer styles', () => {
  const styles = (): string =>
    (BrandGear as unknown as { ɵcmp: { styles: string[] } }).ɵcmp.styles.join('');

  it('turns by whole teeth, so the rest position after a turn is the same drawing', () => {
    const tooth = 360 / BRAND_GEAR.teeth;
    expect(BRAND_GEAR_TURN.hoverDeg % tooth).toBe(0);
    expect(BRAND_GEAR_TURN.tapDeg % tooth).toBe(0);
    expect(styles()).toContain(`rotate: ${BRAND_GEAR_TURN.hoverDeg}deg`);
    expect(styles()).toContain(`rotate: ${BRAND_GEAR_TURN.tapDeg}deg`);
  });

  it('animates the tap with the same property the hover transitions', () => {
    const keyframes = styles().match(/@keyframes[^{]*\{([^]*?\})\s*\}/)?.[1] ?? '';
    expect(keyframes).toContain('rotate:');
    expect(keyframes).not.toContain('transform');
  });

  it('shows the hover turn only where there is a real hover (never a sticky one after a tap)', () => {
    const hoverRules = styles().match(/[^{}]*:hover[^{}]*\{/g) ?? [];
    expect(hoverRules.length).toBeGreaterThan(0);
    const withoutHoverMedia = styles().replace(/@media\s*\(hover:\s*hover\)\s*\{[^]*?\}\s*\}/g, '');
    expect(withoutHoverMedia).not.toContain(':hover');
  });
});
