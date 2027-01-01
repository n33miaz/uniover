import { TestBed } from '@angular/core/testing';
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
});
