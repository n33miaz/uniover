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
