import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { HomeHero } from './home-hero';
import { HomeGlyph } from './home-glyph';

describe('HomeHero', () => {
  function createHero(loading: boolean, dayPart: 'morning' | 'afternoon' | 'evening' = 'morning') {
    const fixture = TestBed.createComponent(HomeHero);
    fixture.componentRef.setInput('loading', loading);
    fixture.componentRef.setInput('dayPart', dayPart);
    fixture.componentRef.setInput('dateLabel', 'Monday, December 30');
    fixture.componentRef.setInput('greeting', 'Good morning');
    fixture.detectChanges();
    return fixture;
  }

  it('shows skeletons without date or greeting while loading', () => {
    const fixture = createHero(true);
    const hero = fixture.nativeElement as HTMLElement;

    expect(hero.querySelector('.date-skeleton')).not.toBeNull();
    expect(hero.querySelector('.greeting-skeleton')).not.toBeNull();
    expect(hero.querySelector('p.date')).toBeNull();
    expect(hero.querySelector('h1')).toBeNull();
  });

  it('shows date and greeting after loading', () => {
    const fixture = createHero(false);
    const hero = fixture.nativeElement as HTMLElement;

    expect(hero.querySelector('p.date')?.textContent?.trim()).toBe('Monday, December 30');
    expect(hero.querySelector('h1')?.textContent?.trim()).toBe('Good morning');
    expect(hero.querySelector('.date-skeleton')).toBeNull();
    expect(hero.querySelector('.greeting-skeleton')).toBeNull();
  });

  it('passes each day part to the glyph and updates it when the input changes', () => {
    const fixture = createHero(true);
    const glyph = fixture.debugElement.query(By.directive(HomeGlyph)).componentInstance as HomeGlyph;
    const dayParts: ('morning' | 'afternoon' | 'evening')[] = ['morning', 'afternoon', 'evening'];

    for (const dayPart of dayParts) {
      fixture.componentRef.setInput('dayPart', dayPart);
      fixture.detectChanges();

      expect(glyph.name()).toBe(dayPart);
    }
  });
});
