import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClockService } from '../../core/time/clock.service';
import { ReceivedFrom } from './received-from';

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
});
