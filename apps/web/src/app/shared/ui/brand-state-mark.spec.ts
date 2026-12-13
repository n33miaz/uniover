import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BRAND_STATE_COLORS, BrandState, brandStateOfTone } from '../../core/brand/brand-state';
import { BrandStateMark } from './brand-state-mark';

@Component({
  imports: [BrandStateMark],
  template: `<!-- eslint-disable @angular-eslint/template/i18n -->
    <app-brand-state-mark [state]="state()" label="Computador" />
    <app-brand-state-mark state="connected" />`,
})
class Host {
  readonly state = signal<BrandState>('connected');
}

describe('BrandStateMark', () => {
  function setup() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const marks = (): HTMLElement[] =>
      Array.from(fixture.nativeElement.querySelectorAll('app-brand-state-mark'));
    return { fixture, marks };
  }

  it('paints the badge in the tray colour of each state', () => {
    const { fixture, marks } = setup();
    for (const state of ['connected', 'error', 'unknown'] as const) {
      fixture.componentInstance.state.set(state);
      fixture.detectChanges();
      expect(marks()[0].querySelector('.badge rect')?.getAttribute('fill')).toBe(
        BRAND_STATE_COLORS[state],
      );
    }
    expect(BRAND_STATE_COLORS.connected).toBe('#1F8A4C');
    expect(BRAND_STATE_COLORS.error).toBe('#B71C1C');
  });

  it('opens the cutout with the two arrows only while updating', () => {
    const { fixture, marks } = setup();
    expect(marks()[0].classList.contains('open')).toBe(false);
    fixture.componentInstance.state.set('updating');
    fixture.detectChanges();
    expect(marks()[0].classList.contains('open')).toBe(true);
    // Duas setas: um arco e uma ponta cada.
    expect(marks()[0].querySelectorAll('.spin path').length).toBe(4);
    expect(marks()[0].getAttribute('data-state')).toBe('updating');
  });

  it('names itself for screen readers', () => {
    const { marks } = setup();
    expect(marks()[0].getAttribute('role')).toBe('img');
    expect(marks()[0].getAttribute('aria-label')).toBe('Computador');
    expect(marks()[0].getAttribute('title')).toBe('Computador');
  });

  it('maps the home dot tones onto the states', () => {
    expect(brandStateOfTone('ok')).toBe('connected');
    expect(brandStateOfTone('warn')).toBe('error');
    expect(brandStateOfTone('connecting')).toBe('unknown');
    expect(brandStateOfTone(null)).toBe('unknown');
  });
});
