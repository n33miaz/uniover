import { TestBed } from '@angular/core/testing';
import { brandGearPath } from '../../core/brand/brand-state';
import { HomeGlyph } from './home-glyph';

describe('HomeGlyph gear', () => {
  function paths(): { cls: string | null; d: string | null }[] {
    const fixture = TestBed.createComponent(HomeGlyph);
    fixture.componentRef.setInput('name', 'gear');
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return Array.from(el.querySelectorAll('path')).map((p) => ({
      cls: p.getAttribute('class'),
      d: p.getAttribute('d'),
    }));
  }

  it('has a soft fill layer behind the line, from the same gear path', () => {
    const layers = paths();
    expect(layers.map((l) => l.cls)).toEqual(['fill', 'line']);
    expect(layers[0].d).toBe(brandGearPath());
    expect(layers[1].d).toBe(brandGearPath());
  });

  it('keeps the centre hole as a second subpath so it stays empty', () => {
    const fill = paths()[0].d ?? '';
    expect(fill.match(/M/g)?.length).toBe(2);
    expect(fill.trim().endsWith('Z')).toBe(true);
  });
});
