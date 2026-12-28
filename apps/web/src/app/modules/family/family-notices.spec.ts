import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { ClockService } from '../../core/time/clock.service';
import { FamilyApi } from './family-api';
import { FamilyNotices } from './family-notices';
import { DAUGHTER, type Household, ME, VISIT, household, member, words } from './family-test-kit';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const OVER = 'Seu acesso acabou. Peça mais tempo a quem convidou.';

describe('FamilyNotices', () => {
  const now = signal(new Date());
  const account = signal<string | null>(ME);
  const families = vi.fn<() => Promise<{ own: Household | null; others: Household[] }>>();
  const start = new Date(2027, 0, 15, 12);

  /** A family of another person, where the account is until that instant. */
  function other(id: string, end: Date | null, more = {}): Household {
    const mine = member(ME, 'Ana', {
      until: end?.toISOString() ?? null,
      length: 'day',
      shares: null,
      ...more,
    });
    const holder = member(VISIT, 'Bia', { isOwner: true, kind: null, paused: null, shares: null });
    return { ...household([]), id, name: 'x', role: 'member', members: [holder, mine] };
  }
  const answer = (...others: Household[]) => families.mockResolvedValue({ own: null, others });

  beforeEach(() => {
    localStorage.clear();
    now.set(start);
    account.set(ME);
    families.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: ClockService, useValue: { now } },
        { provide: SessionState, useValue: { accountId: account } },
        { provide: FamilyApi, useValue: { families } },
      ],
    });
  });

  async function show() {
    const fixture = TestBed.createComponent(FamilyNotices);
    const el = fixture.nativeElement as HTMLElement;
    const settle = async () => {
      for (let i = 0; i < 3; i++) {
        fixture.detectChanges();
        await fixture.whenStable();
      }
    };
    await settle();
    return {
      text: () => words(el),
      count: () => el.querySelectorAll('[role="status"]').length,
      close: async () => {
        el.querySelector('button')!.click();
        await settle();
      },
      at: async (instant: Date) => {
        now.set(instant);
        await settle();
      },
    };
  }
  const after = (ms: number) => new Date(start.getTime() + ms);

  it('takes the end and the length of the account in the family of another person', async () => {
    answer(other('a', after(2 * HOUR)));
    const notice = await show();
    expect(notice.text()).toBe('Seu acesso acaba às 14h.');
    expect(notice.count()).toBe(1);
  });

  it('says nothing about the own family, the end of others, a pause or no end', async () => {
    const mine = household([member(DAUGHTER, 'Filha', { until: after(HOUR).toISOString() })]);
    families.mockResolvedValue({
      own: mine,
      others: [other('a', null), other('b', after(HOUR), { paused: true })],
    });
    expect((await show()).text()).toBe('');
  });

  it('shows only the nearest of several ends', async () => {
    answer(other('a', after(2 * HOUR)), other('b', after(HOUR)), other('c', after(-9 * DAY)));
    const notice = await show();
    expect(notice.text()).toBe('Seu acesso acaba às 13h.');
    expect(notice.count()).toBe(1);
  });

  it('is not hidden by a nearer end that has nothing to say yet', async () => {
    answer(other('a', after(5 * DAY), { length: 'week' }), other('b', after(-6 * DAY)));
    expect((await show()).text()).toBe(OVER);
  });

  it('shows the one of after the end although the one of before was closed', async () => {
    answer(other('a', after(2 * HOUR)));
    const notice = await show();
    await notice.close();
    expect(notice.text()).toBe('');
    await notice.at(after(2 * HOUR));
    expect(notice.text()).toBe(OVER);
    await notice.close();
    expect(notice.text()).toBe('');
    expect((await show()).text()).toBe('');
  });

  it('goes on to the next end when the nearest is closed', async () => {
    answer(other('a', after(HOUR)), other('b', after(2 * HOUR)));
    const notice = await show();
    await notice.close();
    expect(notice.text()).toBe('Seu acesso acaba às 14h.');
  });

  it('asks again when an end arrives: it may have been extended meanwhile', async () => {
    answer(other('a', after(HOUR)));
    const notice = await show();
    expect(families).toHaveBeenCalledTimes(1);
    answer(other('a', after(2 * DAY)));
    await notice.at(after(HOUR));
    expect(families).toHaveBeenCalledTimes(2);
    expect(notice.text()).toBe('');
  });

  it('says nothing when the families cannot be read', async () => {
    families.mockRejectedValue(new Error('offline'));
    expect((await show()).text()).toBe('');
  });
});
