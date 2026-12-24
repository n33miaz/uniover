import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { TvAccess } from './tv-access';
import { TvApi, type TvPowerSchedule } from './tv-api';
import type { TvFailure } from './tv-errors';
import { TvSelection } from './tv-selection';
import { TvStorePowerSchedule } from './tv-store-power-schedule';

const DUE = '2026-10-20T01:00:00Z';
const ZONE = 'America/Sao_Paulo';

const timer = (version: number): TvPowerSchedule => ({
  id: 'timer',
  dueAtUtc: DUE,
  timeZone: ZONE,
  status: 'pending',
  result: null,
  reason: null,
  version,
});

const FORBIDDEN: TvFailure = {
  kind: 'forbidden',
  message: 'not allowed',
  retryAfterSeconds: null,
  help: 'forbidden',
};

describe('TvStorePowerSchedule', () => {
  const api = {
    powerSchedule: vi.fn(),
    savePowerSchedule: vi.fn(),
    cancelPowerSchedule: vi.fn(),
  };
  const done = vi.fn();
  const beginSlow = vi.fn(() => done);
  const power = signal(true);
  const online = signal(true);
  const currentAccount = signal(true);
  const identified = signal(true);
  const linked = signal(true);
  const safePowerOff = signal(true);
  let epoch: number;
  let clock: number;
  let schedule: TvStorePowerSchedule;

  beforeEach(() => {
    for (const fn of Object.values(api)) fn.mockReset();
    done.mockClear();
    beginSlow.mockClear();
    for (const flag of [power, online, currentAccount, identified, linked, safePowerOff])
      flag.set(true);
    epoch = 0;
    clock = 0;
    api.powerSchedule.mockResolvedValue({ active: timer(1), last: timer(0) });
    api.savePowerSchedule.mockResolvedValue(timer(2));
    api.cancelPowerSchedule.mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: TvAccess, useValue: { power } },
        { provide: TvSelection, useValue: { selected: () => ({ online: online() }) } },
        { provide: SlowCommandWatch, useValue: { begin: beginSlow } },
      ],
    });
    schedule = TestBed.runInInjectionContext(
      () =>
        new TvStorePowerSchedule({
          currentAccount,
          identified,
          linked,
          safePowerOff,
          disabledReason: () => 'the computer is off',
          forbidden: () => FORBIDDEN,
          begin: () => epoch,
          live: (asked) => asked === epoch,
          ticket: () => ++clock,
        }),
    );
  });

  it('shows what the server keeps, and hides it while the account is another one', async () => {
    expect(schedule.active()).toBeNull();
    await schedule.refresh();
    expect(schedule.active()).toEqual(timer(1));
    expect(schedule.last()).toEqual(timer(0));
    currentAccount.set(false);
    expect(schedule.active()).toBeNull();
    expect(schedule.last()).toBeNull();
  });

  it('is available only after a reading, with every condition met', async () => {
    expect(schedule.available()).toBe(false);
    await schedule.refresh();
    expect(schedule.available()).toBe(true);
    for (const flag of [power, online, linked, safePowerOff]) {
      flag.set(false);
      expect(schedule.available()).toBe(false);
      flag.set(true);
    }
    expect(schedule.available()).toBe(true);
  });

  it('does not read without the permission, the account or the server', async () => {
    for (const flag of [power, identified, linked]) {
      flag.set(false);
      await schedule.refresh();
      flag.set(true);
    }
    expect(api.powerSchedule).not.toHaveBeenCalled();
  });

  it('keeps what it had when the reading fails', async () => {
    await schedule.refresh();
    api.powerSchedule.mockRejectedValueOnce(new Error('no network'));
    await expect(schedule.refresh()).resolves.toBeUndefined();
    expect(schedule.active()).toEqual(timer(1));
  });

  it('drops the answers that arrive after the TV or the account changed', async () => {
    await schedule.refresh();
    const calls = [schedule.refresh(), schedule.save(DUE, ZONE), schedule.cancel()];
    epoch++;
    schedule.forget();
    await Promise.all(calls);
    expect(schedule.active()).toBeNull();
    expect(schedule.last()).toBeNull();
    expect(schedule.available()).toBe(false);
  });

  it('refuses to save and to cancel without the permission', async () => {
    await schedule.refresh();
    power.set(false);
    await expect(schedule.save(DUE, ZONE)).resolves.toBe(FORBIDDEN);
    await expect(schedule.cancel()).resolves.toBe(FORBIDDEN);
    expect(api.savePowerSchedule).not.toHaveBeenCalled();
    expect(api.cancelPowerSchedule).not.toHaveBeenCalled();
  });

  it('tells why it cannot save when the server cannot keep the timer', async () => {
    await expect(schedule.save(DUE, ZONE)).resolves.toEqual({
      kind: 'agent-offline',
      message: 'the computer is off',
      retryAfterSeconds: null,
      help: 'pc-off',
    });
    expect(api.savePowerSchedule).not.toHaveBeenCalled();
  });

  it('saves and cancels over the version on the screen, and ends the slow notice each time', async () => {
    await schedule.refresh();
    await expect(schedule.save(DUE, ZONE)).resolves.toBeNull();
    expect(api.savePowerSchedule).toHaveBeenCalledWith(DUE, ZONE, 1);
    await expect(schedule.cancel()).resolves.toBeNull();
    expect(api.cancelPowerSchedule).toHaveBeenCalledWith(2);
    expect(schedule.active()).toBeNull();
    expect(beginSlow).toHaveBeenCalledTimes(2);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it('has nothing to cancel when there is no timer', async () => {
    await expect(schedule.cancel()).resolves.toBeNull();
    expect(api.cancelPowerSchedule).not.toHaveBeenCalled();
    expect(beginSlow).not.toHaveBeenCalled();
  });
});
