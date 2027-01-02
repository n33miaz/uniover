import { TestBed } from '@angular/core/testing';
import { HomeGlyph, moduleGlyph } from './home-glyph';

it('draws the robot vacuum in the three layers, the soft one under its own outline', () => {
  const fixture = TestBed.createComponent(HomeGlyph);
  fixture.componentRef.setInput('name', moduleGlyph('vacuum'));
  fixture.detectChanges();
  const paths = [...(fixture.nativeElement as HTMLElement).querySelectorAll('path')];
  expect(paths.map((path) => path.getAttribute('class'))).toEqual(['fill', 'line', 'solid']);
  const [body, line] = paths.map((path) => path.getAttribute('d')!);
  expect(line.startsWith(`${body} `)).toBe(true);
});
