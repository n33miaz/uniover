import { ComponentFixture, TestBed } from '@angular/core/testing';
import { SettingsPageSkeleton } from './settings-page-skeleton';

describe('SettingsPageSkeleton', () => {
  let fixture: ComponentFixture<SettingsPageSkeleton>;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [SettingsPageSkeleton] });
    fixture = TestBed.createComponent(SettingsPageSkeleton);
    fixture.componentRef.setInput('label', 'Carregando');
    fixture.componentRef.setInput('marker', 'settings');
  });

  it('draws the search and the groups of every account while the settings list is waiting', () => {
    fixture.componentRef.setInput('kind', 'list');
    fixture.detectChanges();
    const groups = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.list > *'));
    expect(groups[0].classList).toContain('search');
    // You, the family (one row, no title), your devices and help.
    expect(
      groups
        .slice(1)
        .map((group) => [
          group.querySelectorAll('.label').length,
          group.querySelectorAll('.group > div').length,
        ]),
    ).toEqual([
      [1, 2],
      [0, 1],
      [1, 2],
      [1, 2],
    ]);
    // The theme is the real one, above: no drawing of it here.
    expect(fixture.nativeElement.querySelector('.themes')).toBeNull();
  });

  it('draws the form, usage, abilities, identity and session areas for the profile, in this order', () => {
    fixture.componentRef.setInput('kind', 'profile');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.field')).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('.identity .avatar')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.identity-who')).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('.profile > .label')).toHaveLength(5);
    expect(fixture.nativeElement.querySelectorAll('.card')).toHaveLength(3);
    const blocks = fixture.nativeElement.querySelectorAll('.profile > :not(.label)');
    expect([...blocks].map((block: Element) => block.classList[0])).toEqual([
      'panel',
      'card',
      'card',
      'identity',
      'card',
    ]);
  });

  it('draws three theme choices and the installation line for appearance', () => {
    fixture.componentRef.setInput('kind', 'appearance');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.themes .theme')).toHaveLength(3);
    expect(fixture.nativeElement.querySelector('.install')).not.toBeNull();
  });
});
