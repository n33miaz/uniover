import { TestBed } from '@angular/core/testing';
import { TvIcon, type TvIconName } from './tv-icon';

describe('TvIcon', () => {
  function render(name: TvIconName, inputs: { fillWhenLit?: boolean; filled?: boolean } = {}) {
    const fixture = TestBed.createComponent(TvIcon);
    fixture.componentRef.setInput('name', name);
    if (inputs.fillWhenLit !== undefined) fixture.componentRef.setInput('fillWhenLit', inputs.fillWhenLit);
    if (inputs.filled !== undefined) fixture.componentRef.setInput('filled', inputs.filled);
    fixture.detectChanges();
    return fixture;
  }

  it('marks the SVG decorative and uses the shared view box', () => {
    const fixture = render('home');
    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');

    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('focusable')).toBe('false');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
  });

  it('renders the animated clock face and hands without paths', () => {
    const fixture = render('clock-animated');
    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');

    expect(svg.querySelector('.clock-face circle')).not.toBeNull();
    expect(svg.querySelector('.clock-hands .hour-hand')).not.toBeNull();
    expect(svg.querySelector('.clock-hands .minute-hand')).not.toBeNull();
    expect(svg.querySelector('path')).toBeNull();
  });

  it('renders a solid icon as one filled path without stroke or inner paths', () => {
    const fixture = render('sleep');
    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');
    const paths = Array.from(svg.querySelectorAll('path'));

    expect(paths).toHaveLength(1);
    expect(paths[0].classList.contains('fill')).toBe(true);
    expect(paths[0].getAttribute('d')?.trim()).not.toBe('');
    expect(svg.querySelector('path.inner')).toBeNull();
    expect(svg.querySelector('path:not(.fill)')).toBeNull();
  });

  it('shows an inner path only for listed icons when lit or filled', () => {
    const fixture = render('home');
    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');

    expect(svg.querySelector('path.inner')).toBeNull();

    fixture.componentRef.setInput('fillWhenLit', true);
    fixture.detectChanges();
    expect(svg.querySelector('path.inner')).not.toBeNull();

    fixture.componentRef.setInput('fillWhenLit', false);
    fixture.componentRef.setInput('filled', true);
    fixture.detectChanges();
    expect(svg.querySelector('path.inner')).not.toBeNull();

    const unlisted = render('clock', { filled: true });
    expect(unlisted.nativeElement.querySelector('path.inner')).toBeNull();
  });

  it('renders both the stroke and fill paths for icons with a fill entry', () => {
    const fixture = render('media-previous');
    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');
    const fill = svg.querySelector('path.fill');
    const stroke = svg.querySelector('path:not(.fill)');

    expect(stroke?.getAttribute('d')?.trim()).not.toBe('');
    expect(fill?.getAttribute('d')?.trim()).not.toBe('');
    expect(svg.querySelectorAll('path')).toHaveLength(2);
  });

  it('reacts when the name switches between stroke, solid, and animated icons', () => {
    const fixture = render('home');
    const svg: SVGSVGElement = fixture.nativeElement.querySelector('svg');
    expect(svg.querySelector('path:not(.fill)')).not.toBeNull();
    expect(svg.querySelector('.clock-face')).toBeNull();

    fixture.componentRef.setInput('name', 'sleep');
    fixture.detectChanges();
    expect(svg.querySelector('path.fill')).not.toBeNull();
    expect(svg.querySelector('path:not(.fill)')).toBeNull();

    fixture.componentRef.setInput('name', 'clock-animated');
    fixture.detectChanges();
    expect(svg.querySelector('.clock-face circle')).not.toBeNull();
    expect(svg.querySelector('.clock-hands')).not.toBeNull();
    expect(svg.querySelector('path')).toBeNull();
  });
});
