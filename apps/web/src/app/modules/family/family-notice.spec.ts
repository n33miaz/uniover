import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { FamilyNotice } from './family-notice';
import { words } from './family-test-kit';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const OVER = 'Seu acesso acabou. Peça mais tempo a quem convidou.';

describe('FamilyNotice', () => {
  const now = signal(new Date());
  const account = signal<string | null>('ana');

  beforeEach(() => {
    localStorage.clear();
    account.set('ana');
    TestBed.configureTestingModule({
      providers: [
        { provide: ClockService, useValue: { now } },
        { provide: SessionState, useValue: { accountId: account } },
      ],
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const at = (date: Date, before = 0) => now.set(new Date(date.getTime() - before));
  function show(end: Date | null, length: string | null = 'day') {
    const fixture = TestBed.createComponent(FamilyNotice);
    fixture.componentRef.setInput('until', end?.toISOString() ?? null);
    fixture.componentRef.setInput('length', length);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return {
      text: () => {
        fixture.detectChanges();
        return words(el);
      },
      close: () => el.querySelector('button')!.click(),
      until: (other: Date) => fixture.componentRef.setInput('until', other.toISOString()),
    };
  }

  it.each([
    ['hours:1', 10 * MINUTE],
    ['hours:3', 18 * MINUTE],
    ['hours:12', 72 * MINUTE],
    ['day', 144 * MINUTE],
    ['date:2027-01-15', 144 * MINUTE],
    ['weekend', 288 * MINUTE],
    ['week', 1008 * MINUTE],
    ['month', 24 * HOUR],
  ])('appears in the last tenth of %s, and not a minute before', (length, last) => {
    const end = new Date(2027, 0, 15, 18);
    at(end, last + MINUTE);
    const notice = show(end, length);
    expect(notice.text()).toBe('');
    at(end, last);
    expect(notice.text()).toContain('Seu acesso acaba');
  });

  it.each([
    [new Date(2027, 0, 15, 18), new Date(2027, 0, 15, 17), 'Seu acesso acaba às 18h.'],
    [new Date(2027, 0, 15, 18, 5), new Date(2027, 0, 15, 17), 'Seu acesso acaba às 18h05.'],
    [new Date(2027, 0, 15, 1), new Date(2027, 0, 15, 0, 30), 'Seu acesso acaba à 1h.'],
    [new Date(2027, 0, 16, 0), new Date(2027, 0, 15, 22), 'Seu acesso acaba às 23h59.'],
    [new Date(2027, 0, 16, 1), new Date(2027, 0, 15, 23), 'Seu acesso acaba amanhã, à 1h.'],
    [new Date(2027, 0, 16, 9), new Date(2027, 0, 15, 20), 'Seu acesso acaba amanhã, às 9h.'],
  ])('says when it ends, with the day when it is not today (%s)', (end, today, text) => {
    at(today);
    expect(show(end, 'month').text()).toBe(text);
  });

  it('says that it is over from the instant of the end', () => {
    const end = new Date(2027, 0, 15, 18);
    at(end, 1000);
    const notice = show(end);
    expect(notice.text()).toBe('Seu acesso acaba às 18h.');
    at(end);
    expect(notice.text()).toBe(OVER);
    at(end, -30 * 24 * HOUR);
    expect(notice.text()).toBe(OVER);
  });

  it('says nothing to who has no end', () => {
    expect(show(null, null).text()).toBe('');
  });

  it('closes the notice of before and the one of after apart, also in the next opening', () => {
    const end = new Date(2027, 0, 15, 18);
    at(end, MINUTE);
    const notice = show(end);
    notice.close();
    expect(notice.text()).toBe('');
    expect(show(end).text()).toBe('');
    at(end);
    expect(notice.text()).toBe(OVER);
    notice.close();
    expect(notice.text()).toBe('');
    expect(show(end).text()).toBe('');
  });

  it('stays closed for that end only', () => {
    const end = new Date(2027, 0, 15, 18);
    at(end);
    const notice = show(end);
    notice.close();
    expect(notice.text()).toBe('');

    const later = new Date(end.getTime() + 24 * HOUR);
    at(later, MINUTE);
    notice.until(later);
    expect(notice.text()).toBe('Seu acesso acaba às 18h.');
    notice.close();
    expect(show(end).text()).toBe('');
    expect(show(later).text()).toBe('');
  });

  it('is closed for one account, not for the others of the device', () => {
    const end = new Date(2027, 0, 15, 18);
    at(end);
    show(end).close();
    account.set('bia');
    expect(show(end).text()).toBe(OVER);
  });

  it('closes also where nothing can be stored', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const end = new Date(2027, 0, 15, 18);
    at(end);
    const notice = show(end);
    notice.close();
    expect(notice.text()).toBe('');
  });
});
