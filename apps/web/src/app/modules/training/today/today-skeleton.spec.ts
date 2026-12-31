import { TestBed } from '@angular/core/testing';
import { TodaySkeleton } from './today-skeleton';

describe('TodaySkeleton', () => {
  function render(inputs: { withWeek?: boolean; label?: string } = {}) {
    const fixture = TestBed.createComponent(TodaySkeleton);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const announced = () => host.querySelector('[role="status"]')?.textContent?.trim();
    return { fixture, host, announced };
  }

  it('shows only the day card and marks the host as inside by default', () => {
    const { host } = render();

    expect(host.querySelector('.sk-card')).not.toBeNull();
    expect(host.querySelector('.sk-week')).toBeNull();
    expect(host.querySelector('.sk-free')).toBeNull();
    expect(host.classList.contains('inside')).toBe(true);
  });

  it('adds the week card and the bottom action, without the inside mark, with the week', () => {
    const { host } = render({ withWeek: true });

    expect(host.querySelector('.sk-card')).not.toBeNull();
    expect(host.querySelectorAll('.sk-week .sk-day')).toHaveLength(7);
    expect(host.querySelectorAll('.sk-week .sk-stat')).toHaveLength(3);
    expect(host.querySelector('.sk-free')).not.toBeNull();
    expect(host.classList.contains('inside')).toBe(false);
  });

  it('removes the week card again when the week is turned off', () => {
    const { fixture, host } = render({ withWeek: true });

    fixture.componentRef.setInput('withWeek', false);
    fixture.detectChanges();

    expect(host.querySelector('.sk-week')).toBeNull();
    expect(host.querySelector('.sk-free')).toBeNull();
    expect(host.classList.contains('inside')).toBe(true);
  });

  it('announces the day workout loading by default', () => {
    const { announced } = render();

    expect(announced()).toBe('Carregando o treino do dia…');
  });

  it('passes a custom label to the loading frame', () => {
    const { announced } = render({ label: 'Checking the account…' });

    expect(announced()).toBe('Checking the account…');
  });

  it('keeps every class of its shapes under the sk- prefix, apart from the shared ui- ones', () => {
    const { host } = render({ withWeek: true });
    const shapes = host.querySelector('.sk-home')!;
    const classes = [shapes, ...shapes.querySelectorAll('*')].flatMap((node) =>
      Array.from(node.classList),
    );

    expect(classes).toContain('sk-home');
    expect(classes.filter((name) => !/^(sk|ui)-/.test(name))).toEqual([]);
  });
});
