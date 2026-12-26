import { DOCUMENT } from '@angular/common';
import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import type { UniOverScheduleTimer } from '../../../../core/native/native-plugins';
import { describeFailure } from '../tv-errors';
import { nativeError } from './fake-tv-plugin';
import { phoneCommandFailure } from './phone-errors';
import { PhoneSchedule } from './phone-schedule';
import type { PhoneTv } from './phone-tvs';

const TV = { nativeId: 'n1', tvId: 'phone:n1' } as PhoneTv;
const DUE_AT = Date.UTC(2030, 0, 2, 3, 4, 5);
const DUE_AT_UTC = '2030-01-02T03:04:05.000Z';
const NOTHING = { active: null, last: null };

const createPlugin = () => ({
  get: vi.fn<(options: { id: string }) => Promise<unknown>>().mockResolvedValue({}),
  set: vi.fn<(options: { id: string; dueAt: number }) => Promise<unknown>>().mockResolvedValue({}),
  cancel: vi.fn<(options: { id: string }) => Promise<unknown>>().mockResolvedValue({}),
});

const shaped = (status: string, result: string | null) => ({
  id: `phone:n1:${DUE_AT}`,
  dueAtUtc: DUE_AT_UTC,
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  status,
  result,
  reason: null,
  version: 0,
});

describe('PhoneSchedule', () => {
  let plugin: ReturnType<typeof createPlugin>;

  const install = (schedule: object = plugin) => {
    (window as { Capacitor?: unknown }).Capacitor = { Plugins: { UniOverSchedule: schedule } };
  };
  const schedule = () => TestBed.inject(PhoneSchedule);

  beforeEach(() => {
    plugin = createPlugin();
  });

  afterEach(() => {
    delete (window as { Capacitor?: unknown }).Capacitor;
  });

  describe('without timers in the app', () => {
    it('is not present in a browser, and reads nothing', async () => {
      expect(schedule().present).toBe(false);
      expect(await schedule().read(TV)).toEqual(NOTHING);
    });

    it('does nothing and reports no failure when asked to set or cancel', async () => {
      expect(await schedule().set(TV, DUE_AT_UTC)).toBeNull();
      expect(await schedule().cancel(TV)).toBeNull();
    });

    it('is not present with a plugin that cannot set a timer, and leaves it alone', async () => {
      install({ get: plugin.get, cancel: plugin.cancel });
      expect(schedule().present).toBe(false);
      expect(await schedule().read(TV)).toEqual(NOTHING);
      expect(await schedule().cancel(TV)).toBeNull();
      expect(plugin.get).not.toHaveBeenCalled();
      expect(plugin.cancel).not.toHaveBeenCalled();
    });

    it('is not present in a document without a window', async () => {
      install();
      const injector = Injector.create({
        providers: [
          { provide: PhoneSchedule },
          { provide: DOCUMENT, useValue: { defaultView: null } },
        ],
      });
      const alone = injector.get(PhoneSchedule);
      expect(alone.present).toBe(false);
      expect(await alone.read(TV)).toEqual(NOTHING);
      expect(plugin.get).not.toHaveBeenCalled();
    });
  });

  describe('read', () => {
    beforeEach(() => install());

    it('is present and asks the app by its own id', async () => {
      expect(schedule().present).toBe(true);
      expect(await schedule().read(TV)).toEqual(NOTHING);
      expect(plugin.get).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    });

    it.each<[UniOverScheduleTimer['state'], string, string | null]>([
      ['pending', 'pending', null],
      ['sending', 'dispatching', null],
      ['off', 'completed', 'off'],
      ['already_off', 'completed', 'already_off'],
      ['uncertain', 'completed', 'uncertain'],
      ['missed', 'completed', 'missed'],
      ['failed', 'completed', 'failed'],
    ])('shapes a timer that is %s like one of the server', async (state, status, result) => {
      plugin.get.mockResolvedValue({ active: { dueAt: DUE_AT, state } });
      expect(await schedule().read(TV)).toEqual({ active: shaped(status, result), last: null });
    });

    it('keeps the timer that waits apart from the one that ended', async () => {
      plugin.get.mockResolvedValue({
        active: { dueAt: DUE_AT, state: 'pending' },
        last: { dueAt: DUE_AT, state: 'off' },
      });
      expect(await schedule().read(TV)).toEqual({
        active: shaped('pending', null),
        last: shaped('completed', 'off'),
      });
    });

    it.each([
      ['rejects', () => Promise.reject(nativeError('unreachable'))],
      [
        'throws',
        () => {
          throw new Error('bridge');
        },
      ],
      ['answers nothing', () => Promise.resolve(undefined)],
      ['answers null timers', () => Promise.resolve({ active: null, last: null })],
      [
        'answers a time that is not one',
        () => Promise.resolve({ active: { dueAt: Number.NaN, state: 'pending' } }),
      ],
    ])('reads nothing when the app %s', async (_, get) => {
      plugin.get.mockImplementation(get);
      expect(await schedule().read(TV)).toEqual(NOTHING);
    });
  });

  describe('set and cancel', () => {
    beforeEach(() => install());

    it('sets the time in milliseconds for the TV of the app', async () => {
      expect(await schedule().set(TV, DUE_AT_UTC)).toBeNull();
      expect(plugin.set).toHaveBeenCalledExactlyOnceWith({ id: 'n1', dueAt: DUE_AT });
    });

    it('cancels the timer of the TV of the app', async () => {
      expect(await schedule().cancel(TV)).toBeNull();
      expect(plugin.cancel).toHaveBeenCalledExactlyOnceWith({ id: 'n1' });
    });

    it.each([
      ['no_alarm', 'Permita "Alarmes e lembretes" para o app nas configurações do Android.'],
      ['permission', 'Permita que o app acesse a rede local nas configurações do Android.'],
      ['busy', 'O desligamento agendado já começou.'],
    ])('explains a refusal with %s in its own words', async (code, message) => {
      plugin.set.mockRejectedValue(nativeError(code));
      plugin.cancel.mockRejectedValue(nativeError(code));
      const failure = { kind: 'unknown', message, retryAfterSeconds: null, help: 'unknown' };
      expect(await schedule().set(TV, DUE_AT_UTC)).toEqual(failure);
      expect(await schedule().cancel(TV)).toEqual(failure);
    });

    it.each(['unreachable', 'adb_unauthorized', 'uncertain', 'rate_limited', 'something new'])(
      'explains %s as any command of the phone',
      async (code) => {
        plugin.set.mockRejectedValue(nativeError(code));
        plugin.cancel.mockRejectedValue(nativeError(code));
        const failure = describeFailure(phoneCommandFailure(code));
        expect(await schedule().set(TV, DUE_AT_UTC)).toEqual(failure);
        expect(await schedule().cancel(TV)).toEqual(failure);
      },
    );

    it('takes an error without a code, even thrown at once, as a plain failure', async () => {
      plugin.set.mockImplementation(() => {
        throw new Error('bridge');
      });
      plugin.cancel.mockRejectedValue(undefined);
      const failure = describeFailure(phoneCommandFailure('failed'));
      expect(await schedule().set(TV, DUE_AT_UTC)).toEqual(failure);
      expect(await schedule().cancel(TV)).toEqual(failure);
    });
  });
});
