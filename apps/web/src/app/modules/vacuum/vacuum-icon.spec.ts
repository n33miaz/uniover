import { TestBed } from '@angular/core/testing';
import { VacuumIcon } from './vacuum-icon';

describe('VacuumIcon', () => {
  it('marks the host element as decorative', () => {
    const fixture = TestBed.createComponent(VacuumIcon);
    fixture.detectChanges();

    expect((fixture.nativeElement as HTMLElement).getAttribute('aria-hidden')).toBe('true');
  });

  it('renders the robot outline, bumper, turret, and button in one path', () => {
    const fixture = TestBed.createComponent(VacuumIcon);
    fixture.detectChanges();

    const svg: SVGSVGElement | null = fixture.nativeElement.querySelector('svg');
    expect(svg?.getAttribute('viewBox')).toBe('0 0 24 24');

    const paths = svg?.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect(paths?.[0].getAttribute('d')).toBe(
      'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M6.2 9.2a6.5 6.5 0 0 1 11.6 0 M12 10.2a2.6 2.6 0 1 0 0 5.2 2.6 2.6 0 0 0 0-5.2z M12 18.2h.01',
    );
  });
});
