import { TestBed } from '@angular/core/testing';
import { PcOffIcon } from './pc-off-icon';

describe('PcOffIcon', () => {
  it('renders a decorative svg', () => {
    const fixture = TestBed.createComponent(PcOffIcon);
    fixture.detectChanges();

    const svg: SVGSVGElement | null = fixture.nativeElement.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('focusable')).toBe('false');
  });

  it('draws the monitor and sleep marks without text', () => {
    const fixture = TestBed.createComponent(PcOffIcon);
    fixture.detectChanges();

    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');
    expect(svg.querySelector('rect')).not.toBeNull();
    expect(svg.querySelectorAll('path:not(.z)')).toHaveLength(1);
    expect(svg.querySelectorAll('path.z')).toHaveLength(2);
    expect(svg.querySelector('text')).toBeNull();
  });
});
