import { TestBed } from '@angular/core/testing';
import { Icon } from './icon';
import type { IconName } from './icon';

describe('Icon', () => {
  function render(name: IconName) {
    const fixture = TestBed.createComponent(Icon);
    fixture.componentRef.setInput('name', name);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it.each<IconName>(['tv', 'activity', 'up', 'down', 'grip'])(
    'draws the %s icon as a decorative SVG',
    (name) => {
      const root = render(name);
      const svg = root.querySelector('svg')!;
      const path = svg.querySelector('path');

      expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.getAttribute('focusable')).toBe('false');
      expect(path).not.toBeNull();
      expect(path?.getAttribute('d')).not.toBeNull();
      expect(path?.getAttribute('d')?.trim()).not.toBe('');
    },
  );

  it('uses different graphics for the available icon names', () => {
    const paths = (['tv', 'activity', 'up', 'down', 'grip'] as const).map(
      (name) => render(name).querySelector('path')?.getAttribute('d'),
    );

    expect(new Set(paths).size).toBe(paths.length);
  });
});
