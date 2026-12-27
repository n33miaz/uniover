import { inputBinding, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { BodyGlyph, type BodyGlyphName } from './body-glyph';

// Keyed by the name type, so a new glyph does not compile until it is listed here.
const LAYERS: Record<BodyGlyphName, string> = {
  scale: 'fill line',
  drop: 'fill line',
  ruler: 'fill line',
  user: 'fill line',
  flame: 'fill line',
  camera: 'fill line',
  gallery: 'fill line',
  compare: 'line',
  share: 'line',
};

describe('BodyGlyph', () => {
  async function render(initial: BodyGlyphName) {
    const name = signal(initial);
    const fixture = TestBed.createComponent(BodyGlyph, { bindings: [inputBinding('name', name)] });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const paths = () => Array.from(el.querySelectorAll('svg path'));
    const layers = () =>
      paths()
        .map((path) => path.getAttribute('class'))
        .join(' ');
    return { fixture, el, name, paths, layers };
  }

  it.each(Object.entries(LAYERS))('draws %s with its layers in order', async (name, expected) => {
    const { paths, layers } = await render(name as BodyGlyphName);

    expect(layers()).toBe(expected);
    for (const path of paths()) expect(path.getAttribute('d')).toMatch(/^M/);
  });

  it('hides the drawing from assistive technology and keyboard focus', async () => {
    const { el } = await render('scale');
    const svg = el.querySelector('svg')!;

    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('focusable')).toBe('false');
  });

  it('redraws when the name changes', async () => {
    const [first, second] = ['scale', 'share'] as const;
    const { fixture, name, paths, layers } = await render(first);
    const before = paths().map((path) => path.getAttribute('d'));

    name.set(second);
    await fixture.whenStable();

    expect(layers()).toBe(LAYERS[second]);
    expect(before).not.toContain(paths()[0].getAttribute('d'));
  });
});
