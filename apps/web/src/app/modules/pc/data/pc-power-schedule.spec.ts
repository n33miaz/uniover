import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Observable, Subject, of, throwError } from 'rxjs';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcHttp } from '../../../core/direct/pc-http';
import { PcAvailability } from '../../../core/modules/pc-availability';
import { PcPowerSchedules, parsePcPowerSchedule } from './pc-power-schedule';

const A = { countdownId: 'a', at: '2026-11-07T22:00:00Z' };
const B = { countdownId: 'b', at: '2026-11-07T23:00:00Z' };

describe('PcPowerSchedules', () => {
  const scope = signal('0:conta');
  const inUse = signal<string | null>('pc-1');
  const get = vi.fn<(path: string) => Observable<unknown>>();
  let schedules: PcPowerSchedules;

  beforeEach(() => {
    scope.set('0:conta');
    inUse.set('pc-1');
    get.mockReset();
    TestBed.configureTestingModule({
      providers: [
        { provide: PcHttp, useValue: { get } },
        { provide: PcChoice, useValue: { scope } },
        { provide: PcAvailability, useValue: { inUse } },
      ],
    });
    schedules = TestBed.inject(PcPowerSchedules);
  });

  it('shows what the API tells, and nothing for an older API that does not send it', async () => {
    get.mockReturnValue(of({ agentId: 'pc-1', schedule: A }));
    await schedules.refresh();
    expect(get).toHaveBeenCalledWith('status');
    expect(schedules.active()).toEqual(A);
    get.mockReturnValue(of({ agentId: 'pc-1' }));
    await schedules.refresh();
    expect(schedules.active()).toBeNull();
    expect(schedules.lastSeen()).toBe('a');
  });

  it('keeps what it had when the API does not answer', async () => {
    schedules.accepted(A, schedules.scope());
    get.mockReturnValue(throwError(() => new Error('sem rede')));
    await schedules.refresh();
    expect(schedules.active()).toEqual(A);
  });

  it('a reading that left before the PC accepted never erases the schedule', async () => {
    const answer = new Subject<unknown>();
    get.mockReturnValue(answer);
    const reading = schedules.refresh();
    schedules.accepted(A, schedules.scope());
    answer.next({ schedule: null });
    answer.complete();
    await reading;
    expect(schedules.active()).toEqual(A);
  });

  it('never carries the schedule of one PC or account to another', async () => {
    const asked = schedules.scope();
    schedules.accepted(A, asked);
    inUse.set('pc-2');
    expect(schedules.active()).toBeNull();
    schedules.accepted(B, asked);
    expect(schedules.active()).toBeNull();
    get.mockReturnValue(of({ agentId: 'pc-1', schedule: B }));
    await schedules.refresh();
    expect(schedules.active()).toBeNull();
  });

  it('ending one schedule leaves another alone', () => {
    schedules.accepted(B, schedules.scope());
    schedules.ended('a');
    expect(schedules.active()).toEqual(B);
    schedules.ended('b');
    expect(schedules.active()).toBeNull();
    expect(schedules.lastSeen()).toBeNull();
  });

  it.each([
    null,
    'x',
    {},
    { countdownId: '', at: A.at },
    { countdownId: 'a', at: 'ontem' },
    { at: A.at },
  ])('takes %j as nothing scheduled', (raw) => expect(parsePcPowerSchedule(raw)).toBeNull());
});
