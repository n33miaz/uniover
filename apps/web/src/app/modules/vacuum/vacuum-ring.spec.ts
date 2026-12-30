import { TestBed } from '@angular/core/testing';
import { robotControls } from './vacuum-test-kit';
import { stateText, type VacuumUnit } from './vacuum-types';
import { VacuumRing } from './vacuum-ring';

describe('VacuumRing', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<VacuumRing>>;
  let root: HTMLElement;

  const unit = (id: string, battery: number | undefined, state = 'charging'): VacuumUnit => ({
    id,
    name: id,
    controls: robotControls({ battery, state }),
    failure: null,
  });

  const mount = (value: VacuumUnit) => {
    fixture = TestBed.createComponent(VacuumRing);
    fixture.componentRef.setInput('unit', value);
    fixture.detectChanges();
    root = fixture.nativeElement;
  };

  afterEach(() => fixture?.destroy());

  it('renders the computed state and battery percentage', () => {
    const value = unit('one', 82, 'cleaning');
    mount(value);

    expect(root.querySelector('.state')?.textContent?.trim()).toBe(stateText(value));
    expect(root.querySelector('.battery')?.textContent?.trim()).toBe('82% de bateria');
  });

  it.each([
    [0, '0 360'],
    [50, '135 360'],
    [100, '270 360'],
  ])('renders the decorative battery arc at %i percent', (battery, dasharray) => {
    mount(unit('one', battery));

    const svg = root.querySelector('svg');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');
    expect(svg?.querySelector('.arc')?.getAttribute('stroke-dasharray')).toBe(dasharray);
  });

  it('omits the battery arc and percentage when the unit has no battery value', () => {
    mount(unit('one', undefined));

    expect(root.querySelector('svg')).toBeNull();
    expect(root.querySelector('.battery')).toBeNull();
  });

  it('replaces the sweep when the unit id changes and updates state and arc', () => {
    const first = unit('one', 50, 'charging');
    mount(first);
    const firstRim = root.querySelector('.rim');

    const next = unit('two', 100, 'cleaning');
    fixture.componentRef.setInput('unit', next);
    fixture.detectChanges();

    expect(root.querySelector('.rim')).not.toBe(firstRim);
    expect(root.querySelector('.state')?.textContent?.trim()).toBe(stateText(next));
    expect(root.querySelector('.arc')?.getAttribute('stroke-dasharray')).toBe('270 360');
    expect(root.querySelector('.battery')?.textContent?.trim()).toBe('100% de bateria');
  });
});
