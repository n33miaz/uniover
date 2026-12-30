import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClockService } from '../../core/time/clock.service';
import { ReceivedFrom, untilText } from './received-from';

describe('ReceivedFrom', () => {
  // A Monday.
  const now = signal(new Date(2026, 11, 28, 10));

  function text(owner: string | null, until: string | null) {
    TestBed.configureTestingModule({
      providers: [{ provide: ClockService, useValue: { now } }],
    });
    const fixture = TestBed.createComponent(ReceivedFrom);
    fixture.componentRef.setInput('owner', owner);
    fixture.componentRef.setInput('until', until);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ').trim();
  }
  const sunday = new Date(2027, 0, 4).toISOString();

  function endAfterDays(days: number, hour: number, minute = 0) {
    const end = new Date(2026, 11, 28 + days, hour, minute);
    return end.toISOString();
  }

  it('says whose it is and until when', () => {
    expect(text('Bia', sunday)).toBe('De Bia Até domingo, 23h59');
  });

  it('says only whose it is without an end', () => {
    expect(text('Bia', null)).toBe('De Bia');
  });

  it('says nothing without an owner', () => {
    expect(text(null, sunday)).toBe('');
    TestBed.resetTestingModule();
    expect(text('', null)).toBe('');
  });

  it('says that it is over from the instant of the end', () => {
    expect(text('Bia', now().toISOString())).toBe('De Bia O acesso acabou');
  });

  it('formats same-day end hours with and without zero-padded minutes', () => {
    expect(untilText(endAfterDays(0, 14), now())).toBe('Até hoje, 14h');
    expect(untilText(endAfterDays(0, 14, 5), now())).toBe('Até hoje, 14h05');
  });

  it('formats next-day ends as tomorrow', () => {
    expect(untilText(endAfterDays(1, 9), now())).toBe('Até amanhã, 9h');
  });

  it('omits the year for dates 7 through 329 days away', () => {
    expect(untilText(endAfterDays(7, 9), now())).toBe('Até 04/01, 9h');
    expect(untilText(endAfterDays(329, 9), now())).toBe('Até 22/11, 9h');
  });

  it('includes the year for dates at least 330 days away', () => {
    expect(untilText(endAfterDays(330, 9), now())).toBe('Até 23/11/2027, 9h');
  });

  it('updates the rendered expired text when the clock advances', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: ClockService, useValue: { now } }],
    });
    const fixture = TestBed.createComponent(ReceivedFrom);
    fixture.componentRef.setInput('owner', 'Bia');
    fixture.componentRef.setInput('until', new Date(2026, 11, 28, 11).toISOString());
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ').trim())
      .toBe('De Bia Até hoje, 11h');

    now.set(new Date(2026, 11, 28, 11));
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent?.replace(/\s+/g, ' ').trim())
      .toBe('De Bia O acesso acabou');
  });
});
