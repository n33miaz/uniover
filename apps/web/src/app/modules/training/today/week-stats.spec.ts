import { TestBed } from '@angular/core/testing';
import { WeekStats } from './week-stats';

describe('WeekStats', () => {
  function render(inputs: { ready: boolean; sessions: number; sets: number; volume: string }) {
    const fixture = TestBed.createComponent(WeekStats);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const texts = (tag: string) =>
      Array.from(element.querySelectorAll(tag)).map((node) => node.textContent?.trim());
    return { fixture, labels: () => texts('dt'), values: () => texts('dd') };
  }

  it('holds the three places with a dash until the week is read, then shows the numbers', () => {
    const { fixture, labels, values } = render({
      ready: false,
      sessions: 3,
      sets: 42,
      volume: '600 kg',
    });
    expect(labels()).toEqual(['Treinos', 'Séries', 'Volume']);
    expect(values()).toEqual(['—', '—', '—']);

    fixture.componentRef.setInput('ready', true);
    fixture.detectChanges();

    expect(labels()).toEqual(['Treinos', 'Séries', 'Volume']);
    expect(values()).toEqual(['3', '42', '600 kg']);
  });

  it('shows zeros, not dashes, for a week that was read and has no workout', () => {
    const { values } = render({ ready: true, sessions: 0, sets: 0, volume: '0 kg' });
    expect(values()).toEqual(['0', '0', '0 kg']);
  });
});
