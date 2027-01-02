import { TestBed } from '@angular/core/testing';
import { FamilyActivityShape } from './family-activity-shape';
import { FamilyShape } from './family-shape';

describe('the drawing of a screen that loads', () => {
  const groups = (screen: 'home' | 'invite' | 'family' | 'person') => {
    const fixture = TestBed.createComponent(FamilyShape);
    fixture.componentRef.setInput('screen', screen);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    return [...root.querySelectorAll('.ui-group')].map((group) =>
      [...group.querySelectorAll('.ui-row')].map((row) => !!row.querySelector('.face, .tile')),
    );
  };

  it('has three people and the row of what the family uses', () => {
    expect(groups('home')).toEqual([[true, true, true], [false]]);
  });

  const given = [true, false, true, false, true, true];

  it.each(['invite', 'family'] as const)(
    'has the six rows of what is given, two of them without a tile: %s',
    (screen) => {
      expect(groups(screen)).toEqual([given]);
    },
  );

  it('has the three activity rows before what is given on the page of a person', () => {
    expect(groups('person')).toEqual([[false, false, false], given]);
  });

  it('keeps the room of the last words of the activities with the same words', () => {
    const fixture = TestBed.createComponent(FamilyActivityShape);
    fixture.detectChanges();
    const hint = (fixture.nativeElement as HTMLElement).querySelector('.hint');
    expect(hint?.textContent?.trim()).toBe('Aqui só aparece o que foi feito nas suas coisas.');
  });
});
