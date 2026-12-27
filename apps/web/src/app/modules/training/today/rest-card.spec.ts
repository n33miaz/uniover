import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { RestTimerService } from '../data/session-live/rest-timer.service';
import { LiveStore } from './live-store';
import { RestCard } from './rest-card';

interface Options {
  over?: boolean;
  remaining?: number;
  goalS?: number | null;
  canVibrate?: boolean;
}

function restCard(options: Options = {}) {
  const { over = false, remaining = 90_000, goalS = null, ...inputs } = options;
  const timer = {
    over: signal(over),
    remaining: signal(remaining),
    add: vi.fn(),
    skip: vi.fn(),
  };
  const restGoalS = signal(goalS);
  TestBed.configureTestingModule({
    providers: [
      { provide: RestTimerService, useValue: timer },
      { provide: LiveStore, useValue: { restGoalS } },
    ],
  });
  const fixture = TestBed.createComponent(RestCard);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const text = (selector: string) =>
    el.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
  const button = (label: string) =>
    Array.from(el.querySelectorAll('button')).find((b) => b.textContent?.trim() === label);
  return { fixture, el, timer, restGoalS, text, button };
}

describe('RestCard', () => {
  it('while resting: shows the title, the clock and the two timer actions', () => {
    const { el, text, button } = restCard({ remaining: 89_001 });

    expect(text('.title')).toBe('Descanso');
    expect(text('.time')).toBe('1:30');
    expect(el.querySelector('.rest')?.classList).not.toContain('over');
    expect(button('+15 s')).toBeDefined();
    expect(button('Pular Descanso')).toBeDefined();
    expect(button('Fechar')).toBeUndefined();
  });

  it('when the rest ends: changes the title, drops the note and +15 s, and offers to close', () => {
    const { fixture, el, timer, text, button } = restCard({ canVibrate: true });

    timer.over.set(true);
    timer.remaining.set(0);
    fixture.detectChanges();

    expect(text('.title')).toBe('Descanso terminou');
    expect(text('.time')).toBe('0:00');
    expect(el.querySelector('.rest')?.classList).toContain('over');
    expect(el.querySelector('.note')).toBeNull();
    expect(button('+15 s')).toBeUndefined();
    expect(button('Pular Descanso')).toBeUndefined();
    expect(button('Fechar')).toBeDefined();
  });

  it('empties the ring with the time, from the goal of the rest', () => {
    const { fixture, el, timer } = restCard({ remaining: 120_000, goalS: 120 });
    const left = () =>
      Number(el.querySelector<HTMLElement>('.ring')!.style.getPropertyValue('--left'));
    expect(left()).toBe(1);
    timer.remaining.set(30_000);
    fixture.detectChanges();
    expect(left()).toBe(0.25);
    timer.remaining.set(0);
    fixture.detectChanges();
    expect(left()).toBe(0);
  });

  it('comes back from a reload with the ring as empty as it was, and grows with the added time', () => {
    const { fixture, el, timer } = restCard({ remaining: 60_000, goalS: 120 });
    const left = () =>
      Number(el.querySelector<HTMLElement>('.ring')!.style.getPropertyValue('--left'));
    expect(left()).toBe(0.5);
    timer.remaining.set(150_000);
    fixture.detectChanges();
    expect(left()).toBe(1);
    timer.remaining.set(75_000);
    fixture.detectChanges();
    expect(left()).toBe(0.5);
  });

  it('says whether the device vibrates at the end', () => {
    const { fixture, text } = restCard();
    expect(text('.note')).toBe('Sem vibração: olhe a tela.');

    fixture.componentRef.setInput('canVibrate', true);
    fixture.detectChanges();
    expect(text('.note')).toBe('Vibra no fim.');
  });

  it('shows the rest goal only when there is one', () => {
    const { fixture, el, restGoalS, text } = restCard();
    expect(el.querySelector('.goal')).toBeNull();

    restGoalS.set(125);
    fixture.detectChanges();
    expect(text('.goal')).toBe('meta 2:05');
  });

  it('adds time and skips through the timer, also from the close button', () => {
    const { fixture, timer, button } = restCard();

    button('+15 s')!.click();
    expect(timer.add).toHaveBeenCalledExactlyOnceWith();

    button('Pular Descanso')!.click();
    expect(timer.skip).toHaveBeenCalledTimes(1);

    timer.over.set(true);
    fixture.detectChanges();
    button('Fechar')!.click();
    expect(timer.skip).toHaveBeenCalledTimes(2);
  });
});
