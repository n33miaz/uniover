import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GoogleMark } from './google-mark';

describe('GoogleMark', () => {
  let fixture: ComponentFixture<GoogleMark>;

  beforeEach(() => {
    fixture = TestBed.createComponent(GoogleMark);
    fixture.detectChanges();
  });

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const svg = (): SVGSVGElement | null => host().querySelector('svg');
  const paths = (): SVGPathElement[] => Array.from(host().querySelectorAll('path'));

  it('renders an accessible decorative mark without adding text or focus stops', () => {
    expect(svg()?.getAttribute('viewBox')).toBe('0 0 48 48');
    expect(svg()?.getAttribute('aria-hidden')).toBe('true');
    expect(svg()?.getAttribute('focusable')).toBe('false');
    expect(host().textContent?.trim()).toBe('');
    expect(host().querySelector('[tabindex]')).toBeNull();
  });

  it('renders the four fixed color segments in order with complete path data', () => {
    expect(paths().map((path) => path.getAttribute('fill'))).toEqual([
      '#EA4335',
      '#4285F4',
      '#FBBC05',
      '#34A853',
    ]);

    for (const path of paths()) {
      expect(path.getAttribute('d')).toMatch(/^M.+z$/);
    }
  });

  it('keeps the mark at its fixed inline size', () => {
    expect(getComputedStyle(host()).display).toBe('inline-flex');
    expect(getComputedStyle(host()).flex).toContain('0');
    expect(getComputedStyle(host()).width).toBe('18px');
    expect(getComputedStyle(host()).height).toBe('18px');
    expect(getComputedStyle(svg()!).width).toBe('100%');
    expect(getComputedStyle(svg()!).height).toBe('100%');
  });
});
