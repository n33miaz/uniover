import { TestBed } from '@angular/core/testing';
import { ModuleIconName } from '../../core/modules/module-registry';
import { moduleGlyph, SettingsGlyph, SettingsGlyphName } from './settings-glyph';

describe('moduleGlyph', () => {
  // The Record type makes a new catalog icon fail the type check until it is listed here.
  const expected: Record<ModuleIconName, SettingsGlyphName> = {
    tv: 'tv',
    activity: 'dumbbell',
    launcher: 'tv',
    bag: 'bag',
    health: 'health',
    monitor: 'monitor',
    network: 'network',
    backup: 'backup',
    bell: 'bell',
    desktop: 'desktop',
    video: 'tv',
  };

  it.each(Object.entries(expected) as [ModuleIconName, SettingsGlyphName][])(
    'maps the %s icon to the %s glyph',
    (icon, glyph) => {
      expect(moduleGlyph(icon)).toBe(glyph);
    },
  );
});

describe('SettingsGlyph', () => {
  function render(name: SettingsGlyphName) {
    const fixture = TestBed.createComponent(SettingsGlyph);
    fixture.componentRef.setInput('name', name);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const paths = () => [...element.querySelectorAll('svg > path')];
    return {
      fixture,
      element,
      layers: () => paths().map((path) => path.getAttribute('class')),
      drawings: () => paths().map((path) => path.getAttribute('d')),
    };
  }

  it('draws a decorative svg on a 24 grid', () => {
    const { element } = render('user');

    const svg = element.querySelectorAll('svg');
    expect(svg).toHaveLength(1);
    expect(svg[0].getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg[0].getAttribute('aria-hidden')).toBe('true');
    expect(svg[0].getAttribute('focusable')).toBe('false');
  });

  it.each<[SettingsGlyphName, string[]]>([
    ['chevron', ['line']],
    ['contrast', ['line', 'solid']],
    ['user', ['fill', 'line']],
    ['health', ['fill', 'line', 'line']],
    ['tv', ['fill', 'line', 'line', 'solid']],
  ])('draws the layers of the %s glyph in order', (name, layers) => {
    const glyph = render(name);

    expect(glyph.layers()).toEqual(layers);
    for (const drawing of glyph.drawings()) {
      expect(drawing).toMatch(/^M/);
    }
  });

  it('redraws the paths when the name changes', () => {
    const glyph = render('plus');
    expect(glyph.drawings()).toEqual(['M12 5v14 M5 12h14']);

    glyph.fixture.componentRef.setInput('name', 'contrast');
    glyph.fixture.detectChanges();

    expect(glyph.layers()).toEqual(['line', 'solid']);
    expect(glyph.drawings()).toEqual([
      'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z',
      'M12 3a9 9 0 0 1 0 18z',
    ]);

    glyph.fixture.componentRef.setInput('name', 'check');
    glyph.fixture.detectChanges();

    expect(glyph.layers()).toEqual(['line']);
    expect(glyph.drawings()).toEqual(['M5 12.5l4.5 4.5L19 7.5']);
  });
});
