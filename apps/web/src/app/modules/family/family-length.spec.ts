import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClockService } from '../../core/time/clock.service';
import { extendLabel, FamilyLength } from './family-length';

@Component({
  imports: [FamilyLength],
  template: '<app-family-length [(length)]="length" />',
})
class FamilyLengthHost {
  readonly length = signal('day');
}

describe('extendLabel', () => {
  it.each([
    ['hours:3', '+ 3 h'],
    ['weekend', '+ Fim de semana'],
    ['week', '+ 1 semana'],
    ['month', '+ 1 mês'],
    ['day', '+ 1 dia'],
    ['date:2027-01-31', '+ 1 dia'],
    ['forever', '+ 1 dia'],
    ['unknown', '+ 1 dia'],
  ])('labels %s', (length, expected) => {
    expect(extendLabel(length)).toBe(expected);
  });
});

describe('FamilyLength', () => {
  const now = signal(new Date(2027, 0, 15, 12));

  beforeEach(() => {
    now.set(new Date(2027, 0, 15, 12));
    TestBed.configureTestingModule({
      imports: [FamilyLengthHost],
      providers: [{ provide: ClockService, useValue: { now } }],
    });
  });

  function show(length = 'day') {
    const fixture = TestBed.createComponent(FamilyLengthHost);
    fixture.componentInstance.length.set(length);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const choice = element.querySelector<HTMLSelectElement>('#family-length')!;
    return {
      choice,
      element,
      length: fixture.componentInstance.length,
      select: (value: string) => {
        choice.value = value;
        choice.dispatchEvent(new Event('change'));
        fixture.detectChanges();
      },
      detect: () => fixture.detectChanges(),
    };
  }

  it('renders every choice and selects the current model value', () => {
    const view = show('week');
    expect(Array.from(view.choice.options, option => option.value)).toEqual([
      'hours', 'day', 'weekend', 'week', 'month', 'date', 'forever',
    ]);
    expect(view.choice.value).toBe('week');
  });

  it.each([
    ['hours', 'hours:3'],
    ['day', 'day'],
    ['weekend', 'weekend'],
    ['week', 'week'],
    ['month', 'month'],
    ['date', 'date:2027-01-15'],
    ['forever', 'forever'],
  ])('updates the model when selecting %s', (choice, expected) => {
    const view = show();
    view.select(choice);
    expect(view.length()).toBe(expected);
  });

  it('offers hours 1 through 12 and updates the model on selection', () => {
    const view = show('hours:3');
    const hours = view.element.querySelector<HTMLSelectElement>('#family-hours')!;
    expect(Array.from(hours.options, option => option.value)).toEqual(
      Array.from({ length: 12 }, (_, index) => String(index + 1)),
    );
    hours.value = '12';
    hours.dispatchEvent(new Event('change'));
    expect(view.length()).toBe('hours:12');
  });

  it('bounds the date from today through the same day next year', () => {
    const view = show('date:2027-02-01');
    const date = view.element.querySelector<HTMLInputElement>('#family-date')!;
    expect(date.min).toBe('2027-01-15');
    expect(date.max).toBe('2028-01-15');
    expect(date.value).toBe('2027-02-01');
    date.value = '2027-03-04';
    date.dispatchEvent(new Event('change'));
    expect(view.length()).toBe('date:2027-03-04');
  });

  it('reacts to ClockService signal changes for date bounds', () => {
    const view = show('date');
    now.set(new Date(2027, 1, 28, 12));
    view.detect();
    const date = view.element.querySelector<HTMLInputElement>('#family-date')!;
    expect(date.min).toBe('2027-02-28');
    expect(date.max).toBe('2028-02-28');
  });
});
