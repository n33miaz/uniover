import { TestBed } from '@angular/core/testing';
import { TvIcon, type TvIconName } from '../../../shared/ui/tv-icon';
import { PC_ICON_PATHS, PcIcon, type PcIconName } from './pc-icon';

function pcIcon(name: PcIconName): SVGElement {
  const fixture = TestBed.createComponent(PcIcon);
  fixture.componentRef.setInput('name', name);
  fixture.detectChanges();
  return fixture.nativeElement.querySelector('svg');
}

function tvIcon(name: TvIconName): SVGElement {
  const fixture = TestBed.createComponent(TvIcon);
  fixture.componentRef.setInput('name', name);
  fixture.detectChanges();
  return fixture.nativeElement.querySelector('svg');
}

const drawing = (svg: SVGElement) => svg.querySelector('path')!.getAttribute('d');

describe('PcIcon', () => {
  it.each(['shortcuts', 'media', 'clipboard'] as const)('draws %s filled', (name) => {
    expect(pcIcon(name).getAttribute('fill')).toBe('currentColor');
  });

  it.each([
    ['keyboard', 'keyboard'],
    ['media', 'media-play'],
  ] as const)('draws %s as the TV remote does', (pc, tv) => {
    expect(drawing(pcIcon(pc))).toBe(drawing(tvIcon(tv)));
  });

  it('replaces the drawing when the name changes', () => {
    const fixture = TestBed.createComponent(PcIcon);
    const paths = () =>
      Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('path'), (path) =>
        path.getAttribute('d'),
      );
    fixture.componentRef.setInput('name', 'up');
    fixture.detectChanges();
    expect(paths()).toEqual([PC_ICON_PATHS.up]);

    fixture.componentRef.setInput('name', 'down');
    fixture.detectChanges();

    expect(paths()).toEqual([PC_ICON_PATHS.down]);
  });
});
