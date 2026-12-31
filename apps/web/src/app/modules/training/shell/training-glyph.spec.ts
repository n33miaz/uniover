import { TestBed } from '@angular/core/testing';
import { TrainingGlyph, type TrainingGlyphName } from './training-glyph';

// A Record keyed by the name type makes the type check fail when a glyph is added and not listed here.
const SUPPORTED: Record<TrainingGlyphName, true> = {
  search: true,
  plus: true,
  minus: true,
  close: true,
  check: true,
  back: true,
  next: true,
  up: true,
  down: true,
  grip: true,
  trash: true,
  pencil: true,
  target: true,
  sliders: true,
  gear: true,
  dots: true,
  chart: true,
  list: true,
  link: true,
  info: true,
  alert: true,
  offline: true,
  refresh: true,
  dumbbell: true,
  hourglass: true,
};

const NAMES = Object.keys(SUPPORTED) as TrainingGlyphName[];

describe('TrainingGlyph', () => {
  async function create(name: TrainingGlyphName) {
    const fixture = TestBed.createComponent(TrainingGlyph);
    fixture.componentRef.setInput('name', name);
    await fixture.whenStable();
    const host = fixture.nativeElement as HTMLElement;
    const svg = () => host.querySelector('svg')!;
    const paths = () => Array.from(host.querySelectorAll('path'));
    const layers = () => paths().map((path) => path.getAttribute('class'));
    const drawing = () => paths().map((path) => path.getAttribute('d'));
    const show = async (next: TrainingGlyphName) => {
      fixture.componentRef.setInput('name', next);
      await fixture.whenStable();
    };
    return { host, svg, paths, layers, drawing, show };
  }

  it('draws the paths of the requested glyph inside a single 24-unit svg', async () => {
    const { host, svg, layers, drawing } = await create('plus');

    expect(host.querySelectorAll('svg')).toHaveLength(1);
    expect(svg().getAttribute('viewBox')).toBe('0 0 24 24');
    expect(layers()).toEqual(['line']);
    expect(drawing()).toEqual(['M12 5v14 M5 12h14']);
  });

  it('hides the drawing from assistive technology and keyboard focus', async () => {
    const { host, svg } = await create('search');

    expect(svg().getAttribute('aria-hidden')).toBe('true');
    expect(svg().getAttribute('focusable')).toBe('false');
    expect(host.textContent?.trim()).toBe('');
    expect(host.querySelector('title, [aria-label], [tabindex]')).toBeNull();
  });

  it.each(NAMES)('draws the %s glyph with valid layers', async (name) => {
    const { paths, layers, drawing } = await create(name);

    expect(paths().length).toBeGreaterThan(0);
    for (const layer of layers()) {
      expect(['line', 'fill', 'solid']).toContain(layer);
    }
    for (const d of drawing()) {
      expect(d).toMatch(/^M/);
    }
  });

  it('gives every name its own drawing', async () => {
    const { drawing, show } = await create(NAMES[0]);
    const seen = new Set<string>();

    for (const name of NAMES) {
      await show(name);
      seen.add(drawing().join('|'));
    }

    expect(seen.size).toBe(NAMES.length);
  });

  it('replaces layers and paths when the name changes', async () => {
    const { layers, drawing, show } = await create('pencil');

    expect(layers()).toEqual(['fill', 'line']);

    await show('grip');
    expect(layers()).toEqual(['solid']);

    await show('minus');
    expect(layers()).toEqual(['line']);
    expect(drawing()).toEqual(['M5 12h14']);
  });

  it.each([
    ['20px by default', null, '20px'],
    ['the --glyph-size value', '32px', '32px'],
  ])('is sized to %s', async (_case, glyphSize, expected) => {
    const { host } = await create('check');
    if (glyphSize !== null) {
      host.style.setProperty('--glyph-size', glyphSize);
    }

    const style = getComputedStyle(host);

    expect(style.width).toBe(expected);
    expect(style.height).toBe(expected);
  });
});
