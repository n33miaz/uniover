import { TestBed } from '@angular/core/testing';
import { ScheduleClock } from './schedule-clock';

describe('ScheduleClock', () => {
  function render(inputs: { active?: boolean; open?: boolean } = {}) {
    const fixture = TestBed.createComponent(ScheduleClock);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('is decorative and draws both hands from the centre of the dial', () => {
    const svg = render().querySelector('svg')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('focusable')).toBe('false');
    const hands = [...svg.querySelectorAll('line')];
    expect(hands).toHaveLength(2);
    for (const hand of hands) {
      expect([hand.getAttribute('x1'), hand.getAttribute('y1')]).toEqual(['12', '12']);
    }
  });

  it.each([
    [{}, false, '0'],
    [{ open: true }, false, '1'],
    [{ active: true }, true, '1'],
    [{ active: true, open: true }, true, '2'],
  ])('with %o has active=%s and is %s half hours ahead', (inputs, active, halfHours) => {
    const host = render(inputs);
    expect(host.classList.contains('active')).toBe(active);
    expect(host.style.getPropertyValue('--half-hours')).toBe(halfHours);
  });
});
