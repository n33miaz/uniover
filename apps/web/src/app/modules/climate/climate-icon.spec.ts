import { TestBed } from '@angular/core/testing';
import { ClimateIcon } from './climate-icon';
import type { ClimateMode } from './climate-types';

describe('ClimateIcon', () => {
  it('marks the host as decorative and renders one path in a 24 by 24 SVG', () => {
    const fixture = TestBed.createComponent(ClimateIcon);
    fixture.componentRef.setInput('mode', null);
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).getAttribute('aria-hidden')).toBe('true');

    const svg: SVGSVGElement | null = fixture.nativeElement.querySelector('svg');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg?.querySelectorAll('path')).toHaveLength(1);
  });

  it.each([
    [
      'cool',
      'M12 3v18 M4.2 7.5l15.6 9 M19.8 7.5l-15.6 9 M9.5 4.5L12 7l2.5-2.5 M9.5 19.5L12 17l2.5 2.5',
    ],
    [
      'heat',
      'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2.5v2.5 M12 19v2.5 M2.5 12H5 M19 12h2.5 M5.3 5.3L7 7 M17 17l1.7 1.7 M18.7 5.3L17 7 M7 17l-1.7 1.7',
    ],
    ['dry', 'M12 3.5c3.6 4.2 5.8 7 5.8 10.2a5.8 5.8 0 0 1-11.6 0C6.2 10.5 8.4 7.7 12 3.5z'],
    [
      'fan',
      'M3 9h11a2.7 2.7 0 1 0-2.6-3.5 M3 13h15.3a2.6 2.6 0 1 1-2.5 3.4 M3 17h7.5a2 2 0 1 1-1.9 2.6',
    ],
    [
      'auto',
      'M19.5 10a7.8 7.8 0 0 0-14.2-2 M5 4v4.2h4.2 M4.5 14a7.8 7.8 0 0 0 14.2 2 M19 20v-4.2h-4.2',
    ],
    [
      'offline',
      'M3 3l18 18 M5.5 12.5a10 10 0 0 1 4-2.3 M14.5 10.2a10 10 0 0 1 4 2.3 M9 16a5 5 0 0 1 6 0 M12 19.5h.01',
    ],
    [
      null,
      'M5 5h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M7 10h10 M8 16v3 M12 16v3 M16 16v3',
    ],
  ] as const satisfies readonly (readonly [ClimateMode | 'offline' | null, string])[])(
    'renders the %s path',
    (mode, expectedPath) => {
      const fixture = TestBed.createComponent(ClimateIcon);
      fixture.componentRef.setInput('mode', mode);
      fixture.detectChanges();

      const path: SVGPathElement | null = fixture.nativeElement.querySelector('svg path');
      expect(path?.getAttribute('d')).toBe(expectedPath);
    },
  );

  it('redraws in place and stays decorative when the mode changes', () => {
    const fixture = TestBed.createComponent(ClimateIcon);
    const host = fixture.nativeElement as HTMLElement;
    const draw = (mode: ClimateMode | null) => {
      fixture.componentRef.setInput('mode', mode);
      fixture.detectChanges();
      return host.querySelector('svg path')?.getAttribute('d');
    };

    const cool = draw('cool');
    const svg = host.querySelector('svg');
    const heat = draw('heat');
    const unit = draw(null);

    expect(new Set([cool, heat, unit]).size).toBe(3);
    expect(draw('cool')).toBe(cool);
    expect(host.querySelector('svg')).toBe(svg);
    expect(host.querySelectorAll('svg path')).toHaveLength(1);
    expect(host.getAttribute('aria-hidden')).toBe('true');
  });
});
