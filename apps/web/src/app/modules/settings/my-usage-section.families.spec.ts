import { TestBed, ComponentFixture } from '@angular/core/testing';
import { MyFamilyUsage } from './my-usage-section.families';
import { familyTime, familyModule } from '../../shared/usage/usage-week-test-kit';

const family = (
  over: {
    id: string;
    name: string;
    holderName: string;
    usage?: ReturnType<typeof familyTime>;
  } = { id: '1', name: 'Família', holderName: 'Titular', usage: undefined },
) => ({
  id: over.id,
  name: over.name,
  holderId: `h${over.id}`,
  holderName: over.holderName,
  usage: over.usage ?? familyTime(familyModule('tv', { minutesUsedToday: 30 })),
});

describe('MyFamilyUsage', () => {
  let fixture: ComponentFixture<MyFamilyUsage>;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [MyFamilyUsage] });
    fixture = TestBed.createComponent(MyFamilyUsage);
  });

  function setFamilies(fams: ReturnType<typeof family>[]) {
    fixture.componentRef.setInput('families', fams);
    fixture.detectChanges();
  }

  function sections(): HTMLElement[] {
    return Array.from(fixture.nativeElement.querySelectorAll('section'));
  }

  it('renders nothing when families input is empty', () => {
    setFamilies([]);
    expect(sections()).toHaveLength(0);
  });

  it('renders one section per family with correct aria-labelledby and h3 id match', () => {
    const fams = [
      family({ id: 'fam-1', name: 'Família Um', holderName: 'Ana' }),
      family({ id: 'fam-2', name: 'Família Dois', holderName: 'Bruno' }),
    ];
    setFamilies(fams);

    const secs = sections();
    expect(secs).toHaveLength(2);

    secs.forEach((section, index) => {
      const fam = fams[index];
      const expectedId = `usage-family-${fam.id}`;
      expect(section.getAttribute('aria-labelledby')).toBe(expectedId);

      const h3 = section.querySelector('h3');
      expect(h3).not.toBeNull();
      expect(h3?.id).toBe(expectedId);
      expect(h3?.textContent?.trim()).toBe(fam.name);
    });
  });

  it('displays app-usage-week with correct usage and key per family', () => {
    const customUsage = familyTime(familyModule('tv', { minutesUsedToday: 45 }));
    const fams = [
      family({ id: 'fam-a', name: 'Família A', holderName: 'Carlos', usage: customUsage }),
      family({ id: 'fam-b', name: 'Família B', holderName: 'Diana' }),
    ];
    setFamilies(fams);

    const usageWeeks = fixture.nativeElement.querySelectorAll('app-usage-week');
    expect(usageWeeks).toHaveLength(2);

    // The key input is used for the radio group name: 'usage-week-' + key
    const radioGroups = fixture.nativeElement.querySelectorAll(
      'input[type="radio"]',
    ) as NodeListOf<HTMLInputElement>;
    expect(radioGroups.length).toBeGreaterThan(0);
    expect(radioGroups[0].getAttribute('name')).toBe('usage-week-fam-a');
    // Find a radio from the second usage-week
    const secondGroupRadio = Array.from(radioGroups).find(
      (r) => r.getAttribute('name') === 'usage-week-fam-b',
    );
    expect(secondGroupRadio).not.toBeNull();
  });

  it('displays holder hint with family.holderName', () => {
    const fams = [
      family({ id: 'fam-1', name: 'Família', holderName: 'Eduardo' }),
      family({ id: 'fam-2', name: 'Outra', holderName: 'Fernanda' }),
    ];
    setFamilies(fams);

    const hints = fixture.nativeElement.querySelectorAll('.hint');
    expect(hints).toHaveLength(2);
    expect(hints[0].textContent?.trim()).toContain('Eduardo vê este tempo');
    expect(hints[1].textContent?.trim()).toContain('Fernanda vê este tempo');
  });

  it('updates cleanly when a family is added', () => {
    setFamilies([family({ id: 'fam-1', name: 'Primeira', holderName: 'Um' })]);
    expect(sections()).toHaveLength(1);

    setFamilies([
      family({ id: 'fam-1', name: 'Primeira', holderName: 'Um' }),
      family({ id: 'fam-2', name: 'Segunda', holderName: 'Dois' }),
    ]);
    expect(sections()).toHaveLength(2);
    expect(sections()[1].querySelector('h3')?.textContent?.trim()).toBe('Segunda');
  });

  it('updates cleanly when a family is removed', () => {
    setFamilies([
      family({ id: 'fam-1', name: 'Primeira', holderName: 'Um' }),
      family({ id: 'fam-2', name: 'Segunda', holderName: 'Dois' }),
      family({ id: 'fam-3', name: 'Terceira', holderName: 'Três' }),
    ]);
    expect(sections()).toHaveLength(3);

    setFamilies([
      family({ id: 'fam-1', name: 'Primeira', holderName: 'Um' }),
      family({ id: 'fam-3', name: 'Terceira', holderName: 'Três' }),
    ]);
    expect(sections()).toHaveLength(2);
    expect(sections()[0].querySelector('h3')?.textContent?.trim()).toBe('Primeira');
    expect(sections()[1].querySelector('h3')?.textContent?.trim()).toBe('Terceira');
  });

  it('updates cleanly when families are reordered', () => {
    setFamilies([
      family({ id: 'fam-1', name: 'Primeira', holderName: 'Um' }),
      family({ id: 'fam-2', name: 'Segunda', holderName: 'Dois' }),
      family({ id: 'fam-3', name: 'Terceira', holderName: 'Três' }),
    ]);
    const initialOrder = sections().map((s) => s.querySelector('h3')?.textContent?.trim());
    expect(initialOrder).toEqual(['Primeira', 'Segunda', 'Terceira']);

    setFamilies([
      family({ id: 'fam-3', name: 'Terceira', holderName: 'Três' }),
      family({ id: 'fam-1', name: 'Primeira', holderName: 'Um' }),
      family({ id: 'fam-2', name: 'Segunda', holderName: 'Dois' }),
    ]);
    const reordered = sections().map((s) => s.querySelector('h3')?.textContent?.trim());
    expect(reordered).toEqual(['Terceira', 'Primeira', 'Segunda']);
  });
});
