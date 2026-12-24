import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { createFakeTvStore, makeTv } from '../tv-test-kit';
import { createFakeTvPlugin, nativeError } from './transport/fake-tv-plugin';
import { PhoneTvs, phoneTvsStorageKey } from './transport/phone-tvs';
import { TvAccess } from './tv-access';
import { TvApi, type TvPowerSchedule } from './tv-api';
import { TvPowerSchedules } from './tv-power-schedule';
import { TvStore } from './tv-store';

const HOUR = 3_600_000;
const ZONE = 'America/Sao_Paulo';

/** A timer of the server. */
const kept = (over: Partial<TvPowerSchedule> = {}): TvPowerSchedule => ({
  id: 'schedule',
  dueAtUtc: new Date(Date.now() + 2 * HOUR).toISOString(),
  timeZone: ZONE,
  status: 'pending',
  result: null,
  reason: null,
  version: 3,
  ...over,
});

describe('TvPowerSchedules', () => {
  const due = new Date(Date.now() + HOUR).toISOString();
  /** What happened, in order, on both sides. */
  let log: string[];
  let timer: { active?: object; last?: object };
  let store: ReturnType<typeof createFakeTvStore>;
  let tvPlugin: ReturnType<typeof createFakeTvPlugin>;
  const native = { get: vi.fn(), set: vi.fn(), cancel: vi.fn() };
  const api = { powerSchedule: vi.fn(), cancelPowerSchedule: vi.fn(), savePowerSchedule: vi.fn() };

  /**
   * `link`: the TV of the account the phone's TV is, or `null` for one only of the phone. `online`: the agent of the TV.
   * `app`: this version of the app keeps timers.
   */
  const start = async ({
    link = 'casa' as string | null,
    online = false,
    app = true,
    reached = true,
  } = {}): Promise<TvPowerSchedules> => {
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: link }));
    tvPlugin.install();
    if (app) {
      Object.assign((window as unknown as { Capacitor: { Plugins: object } }).Capacitor.Plugins, {
        UniOverSchedule: native,
      });
    }
    store.tvs.set([makeTv(link ?? 'phone:n1', { online, appOnly: link === null })]);
    store.canSchedulePowerOff.set(online);
    await TestBed.inject(PhoneTvs).start();
    if (reached) tvPlugin.state('n1');
    const schedules = TestBed.inject(TvPowerSchedules);
    await schedules.refresh();
    return schedules;
  };

  beforeEach(() => {
    localStorage.clear();
    log = [];
    timer = {};
    store = createFakeTvStore();
    store.savePowerSchedule.mockImplementation(async () => {
      log.push('server set');
      return null;
    });
    store.cancelPowerSchedule.mockImplementation(async () => {
      log.push('server cancel');
      return null;
    });
    tvPlugin = createFakeTvPlugin();
    tvPlugin.has('n1');
    native.get.mockReset().mockImplementation(async () => timer);
    native.set.mockReset().mockImplementation(async ({ dueAt }: { dueAt: number }) => {
      log.push('phone set');
      timer = { ...timer, active: { dueAt, state: 'pending' } };
    });
    native.cancel.mockReset().mockImplementation(async () => {
      log.push('phone cancel');
      timer = { ...timer, active: undefined };
    });
    api.powerSchedule.mockReset().mockResolvedValue({ active: null, last: null });
    api.cancelPowerSchedule.mockReset().mockImplementation(async () => {
      log.push('server cancel');
    });
    api.savePowerSchedule.mockReset().mockImplementation(async () => {
      log.push('server set');
    });
    TestBed.configureTestingModule({
      providers: [
        { provide: TvStore, useValue: store },
        { provide: TvApi, useValue: api },
        { provide: TvAccess, useValue: { power: () => true } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
  });

  afterEach(() => tvPlugin.remove());

  describe('who keeps the timer', () => {
    it('is the computer while its agent is online, even when the phone reaches the TV', async () => {
      const schedules = await start({ online: true });
      expect(schedules.keeper()).toBe('computer');
      expect(await schedules.save(due, ZONE)).toBeNull();
      expect(log).toEqual(['server set']);
      expect(store.savePowerSchedule).toHaveBeenCalledWith(due, ZONE);
    });

    it('is the phone when the agent is offline and the phone reaches the TV', async () => {
      const schedules = await start();
      expect(schedules.keeper()).toBe('phone');
      expect(await schedules.save(due, ZONE)).toBeNull();
      expect(log).toEqual(['phone set']);
      expect(native.set).toHaveBeenCalledWith({ id: 'n1', dueAt: Date.parse(due) });
      expect(schedules.active()).toMatchObject({ dueAtUtc: due, status: 'pending' });
      expect(schedules.activeKeeper()).toBe('phone');
    });

    it('is the phone for a TV without a computer, and the server is not asked', async () => {
      const schedules = await start({ link: null });
      expect(schedules.keeper()).toBe('phone');
      expect(await schedules.save(due, ZONE)).toBeNull();
      expect(log).toEqual(['phone set']);
      expect(api.powerSchedule).not.toHaveBeenCalled();
    });

    it('is nobody when the phone does not reach the TV, and the computer is what is missing', async () => {
      const schedules = await start({ reached: false });
      expect(schedules.keeper()).toBeNull();
      expect(schedules.missing()).toBe('computer');
    });

    it('is nobody for a family the app does not turn off', async () => {
      tvPlugin = createFakeTvPlugin(['key']);
      tvPlugin.has('n1');
      const schedules = await start({ link: null });
      expect(schedules.keeper()).toBeNull();
      expect(schedules.missing()).toBeNull();
    });

    it('is nobody in an app without timers, which has an update', async () => {
      const schedules = await start({ app: false });
      expect(schedules.keeper()).toBeNull();
      expect(schedules.missing()).toBe('update');
    });
  });

  describe('never both', () => {
    it('takes the timer from the server before the phone keeps it', async () => {
      const schedules = await start();
      api.powerSchedule.mockResolvedValue({ active: kept(), last: null });
      expect(await schedules.save(due, ZONE)).toBeNull();
      expect(log).toEqual(['server cancel', 'phone set']);
      expect(api.cancelPowerSchedule).toHaveBeenCalledWith(3);
    });

    it('does not set the phone when the server cannot tell what it has', async () => {
      const schedules = await start();
      api.powerSchedule.mockRejectedValue(new HttpErrorResponse({ status: 0 }));
      expect((await schedules.save(due, ZONE))?.message).toBeTruthy();
      expect(log).toEqual([]);
    });

    it('does not set the phone when the server is already sending or keeps its timer', async () => {
      const schedules = await start();
      api.powerSchedule.mockResolvedValue({ active: kept({ status: 'dispatching' }), last: null });
      expect((await schedules.save(due, ZONE))?.message).toBeTruthy();
      api.powerSchedule.mockResolvedValue({ active: kept(), last: null });
      api.cancelPowerSchedule.mockRejectedValue(new HttpErrorResponse({ status: 409 }));
      expect((await schedules.save(due, ZONE))?.message).toBeTruthy();
      expect(log).toEqual([]);
    });

    it('gives the server its timer back when the phone could not keep the new one', async () => {
      const schedules = await start();
      const before = kept();
      api.powerSchedule.mockResolvedValue({ active: before, last: null });
      native.set.mockRejectedValue(nativeError('no_alarm'));
      expect((await schedules.save(due, ZONE))?.message).toContain('Alarmes e lembretes');
      expect(log).toEqual(['server cancel', 'server set']);
      expect(api.savePowerSchedule).toHaveBeenCalledWith(before.dueAtUtc, ZONE, null);
    });

    it('takes the timer from the phone before the computer, back online, keeps it', async () => {
      timer = { active: { dueAt: Date.parse(due), state: 'pending' } };
      const schedules = await start({ online: true });
      expect(schedules.activeKeeper()).toBe('phone');
      expect(await schedules.save(kept().dueAtUtc, ZONE)).toBeNull();
      expect(log).toEqual(['phone cancel', 'server set']);
      expect(schedules.active()).toBeNull();
    });

    it('does not ask the server while the phone is already sending', async () => {
      timer = { active: { dueAt: Date.parse(due), state: 'sending' } };
      const schedules = await start({ online: true });
      expect(schedules.active()?.status).toBe('dispatching');
      native.cancel.mockRejectedValue(nativeError('busy'));
      expect((await schedules.save(due, ZONE))?.message).toBeTruthy();
      expect(log).toEqual([]);
    });
  });

  it('cancels the timer where it is', async () => {
    timer = { active: { dueAt: Date.parse(due), state: 'pending' } };
    const schedules = await start();
    expect(await schedules.cancel()).toBeNull();
    expect(log).toEqual(['phone cancel']);
    expect(schedules.active()).toBeNull();

    store.powerSchedule.set(kept());
    expect(schedules.activeKeeper()).toBe('computer');
    expect(await schedules.cancel()).toBeNull();
    expect(log).toEqual(['phone cancel', 'server cancel']);
  });

  it('shows the last one that ended, whoever carried it out', async () => {
    timer = { last: { dueAt: Date.now() - HOUR, state: 'missed' } };
    const schedules = await start();
    expect(schedules.last()).toMatchObject({ status: 'completed', result: 'missed' });
    store.lastPowerSchedule.set(
      kept({ status: 'completed', result: 'off', dueAtUtc: new Date().toISOString() }),
    );
    expect(schedules.last()?.result).toBe('off');
  });

  it('shows nothing of another TV', async () => {
    timer = { active: { dueAt: Date.parse(due), state: 'pending' } };
    const schedules = await start();
    expect(schedules.active()).not.toBeNull();
    store.tvs.set([makeTv('quarto', { online: false })]);
    expect(schedules.active()).toBeNull();
  });

  it('an app that does not answer leaves the timer of the server as it is', async () => {
    native.get.mockRejectedValue(nativeError('origin'));
    store.powerSchedule.set(kept());
    const schedules = await start();
    expect(schedules.active()?.id).toBe('schedule');
    expect(schedules.activeKeeper()).toBe('computer');
  });
});
