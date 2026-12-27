import { ComponentFixture, TestBed } from '@angular/core/testing';

import { AuthGlyph, AuthGlyphName } from './auth-glyph';

/** Expected layers of every drawing, back to front. The record type keeps this list complete. */
const LAYERS: Record<AuthGlyphName, readonly string[]> = {
  eye: ['line', 'line'],
  'eye-off': ['line', 'line'],
  'check-circle': ['fill', 'line', 'draw'],
  circle: ['line'],
  'alert-circle': ['fill', 'line', 'line'],
  warning: ['fill', 'line', 'line'],
  clock: ['fill', 'line', 'line'],
  lock: ['fill', 'line', 'line'],
  'wifi-off': ['line', 'line'],
  'link-off': ['line', 'line'],
  'mail-off': ['fill', 'line', 'line', 'line'],
  mail: ['line', 'line'],
  sun: ['fill', 'line'],
  moon: ['fill', 'line'],
  shield: ['fill', 'line', 'draw'],
  caps: ['fill', 'line'],
};

const NAMES = Object.keys(LAYERS) as AuthGlyphName[];

describe('AuthGlyph', () => {
  let fixture: ComponentFixture<AuthGlyph>;

  beforeEach(() => {
    fixture = TestBed.createComponent(AuthGlyph);
  });

  async function show(name: AuthGlyphName): Promise<void> {
    fixture.componentRef.setInput('name', name);
    await fixture.whenStable();
  }

  const host = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const paths = (): SVGPathElement[] => Array.from(host().querySelectorAll('path'));
  const layerClasses = (): string[] => paths().map((path) => path.getAttribute('class') ?? '');
  const pathLengths = (): (string | null)[] =>
    paths().map((path) => path.getAttribute('pathLength'));
  const data = (): string[] => paths().map((path) => path.getAttribute('d') ?? '');

  it('hides the drawing from assistive technology and keeps it out of the tab order', async () => {
    await show('lock');

    const svg = host().querySelector('svg');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.getAttribute('focusable')).toBe('false');
    expect(host().textContent?.trim()).toBe('');
  });

  it.each(NAMES)('draws the layers of "%s" in order', async (name) => {
    await show(name);

    expect(layerClasses()).toEqual(LAYERS[name]);
    for (const d of data()) {
      expect(d).toMatch(/^M/);
    }
    expect(pathLengths()).toEqual(LAYERS[name].map((layer) => (layer === 'draw' ? '1' : null)));
  });

  it('paints the soft fill with the same shape as the outline over it', async () => {
    await show('warning');

    const [fill, outline] = data();
    expect(fill).toBe(outline);
  });

  it('replaces the drawing when the name changes, without leftover layers', async () => {
    await show('mail-off');
    const crossed = data();

    await show('circle');

    expect(layerClasses()).toEqual(['line']);
    expect(pathLengths()).toEqual([null]);
    expect(crossed).not.toContain(data()[0]);
  });

  it('moves the normalised path length with the self-drawing stroke', async () => {
    await show('check-circle');
    expect(pathLengths()).toEqual([null, null, '1']);

    await show('mail-off');

    expect(pathLengths()).toEqual([null, null, null, null]);
  });

  it('rejects a name that has no drawing', () => {
    fixture.componentRef.setInput('name', 'unknown');

    expect(() => fixture.detectChanges()).toThrow(TypeError);
  });

  it('requires a name', () => {
    expect(() => fixture.detectChanges()).toThrow(/NG0950/);
  });
});
