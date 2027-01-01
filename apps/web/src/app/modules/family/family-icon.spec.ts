import { TestBed } from '@angular/core/testing';
import { FamilyIcon } from './family-icon';

describe('the icon of a module', () => {
  const layers = (module: string) => {
    const fixture = TestBed.createComponent(FamilyIcon);
    fixture.componentRef.setInput('module', module);
    fixture.detectChanges();
    const paths = (fixture.nativeElement as HTMLElement).querySelectorAll('path');
    return [...paths].map((path) => path.getAttribute('class'));
  };

  it.each(['module:tv', 'module:pc'])('has the three layers: %s', (module) => {
    expect(layers(module)).toEqual(['fill', 'line', 'solid']);
  });

  it('draws nothing for a module it does not know', () => {
    expect(layers('module:videos')).toEqual([]);
  });
});
