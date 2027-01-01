import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WAIT_FOR_PAINT } from '../../../core/tv-permission/after-paint';
import { TvPromptLease } from '../../../core/tv-permission/tv-prompt-lease';
import {
  ADB_CONFIRM_POLL_MS,
  ADB_CONFIRM_TRIES,
  ADB_DONE_MS,
  TvAdbPermission,
} from './tv-adb-permission';
import { TvApi } from './tv-api';
import type { TvState } from './tv-types';
import { HOT } from '../tv-test-kit';

const PROBLEM = 'https://uniover.app/problems/';

function failure(status: number, kind: string, extra: Record<string, unknown> = {}) {
  return new HttpErrorResponse({
    status,
    error: { type: PROBLEM + kind, title: kind, status, ...extra },
  });
}

const unauthorized = () => failure(502, 'command-failed', { agentError: 'adb_unauthorized' });
/** Tempo que a conferência do aviso leva até desistir (a primeira leitura é imediata). */
const CONFIRM_TOTAL_MS = ADB_CONFIRM_POLL_MS * (ADB_CONFIRM_TRIES - 1);

describe('TvAdbPermission cases', () => {
  let permission: TvAdbPermission;
  let api: {
    refreshShortcuts: ReturnType<typeof vi.fn<() => Promise<void>>>;
    rebindAdb: ReturnType<typeof vi.fn<() => Promise<void>>>;
    state: ReturnType<typeof vi.fn<() => Promise<TvState>>>;
  };

  let order: string[];
  let lost: ReturnType<typeof signal<boolean>>;
  let onLost: (() => void) | undefined;
  let release: ReturnType<typeof vi.fn>;
  const leases = { hold: vi.fn() };

  const agentSays = (adbPermission: TvState['adbPermission'], reason: string | null = null) =>
    api.state.mockResolvedValue({ ...HOT, adbPermission, adbPermissionReason: reason });

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    order = [];
    lost = signal(false);
    onLost = undefined;
    release = vi.fn(() => order.push('release'));
    leases.hold.mockReset().mockImplementation(async (_tv: unknown, cb?: () => void) => {
      order.push(`lease:${permission.phase()}`);
      onLost = cb;
      return { lost: lost.asReadonly(), release };
    });
    api = {
      refreshShortcuts: vi.fn<() => Promise<void>>().mockImplementation(async () => {
        order.push('request');
      }),
      rebindAdb: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
      state: vi.fn<() => Promise<TvState>>().mockResolvedValue(HOT),
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: TvApi, useValue: api },
        { provide: TvPromptLease, useValue: leases },
        { provide: WAIT_FOR_PAINT, useValue: () => Promise.resolve() },
      ],
    });
    permission = TestBed.inject(TvAdbPermission);
    permission.attach();
  });

  afterEach(() => {
    permission.detach();
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('Pedir na TV', () => {
    it('asks with the same request as Atualizar lista and shows the notice only once the agent says "pending"', async () => {
      permission.denied();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      agentSays('pending');
      await permission.ask();
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(permission.sheetOpen()).toBe(false);
      expect(permission.waiting()).toBe(true);
    });

    it('without "pending" there is no notice: the sheet says the TV showed nothing', async () => {
      permission.denied();
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      agentSays('missing', 'never');
      await permission.ask();
      expect(permission.waiting()).toBe(false);
      expect(permission.phase()).toBe('asking');
      await vi.advanceTimersByTimeAsync(CONFIRM_TOTAL_MS + 10);
      expect(permission.waiting()).toBe(false);
      expect(permission.sheetOpen()).toBe(true);
      expect(permission.phase()).toBe('noprompt');
      expect(api.state).toHaveBeenCalledTimes(ADB_CONFIRM_TRIES);
    });

    it('a "pending" that shows up during the check wins, and no "forgot" sheet interferes', async () => {
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      agentSays('missing', 'tv_forgot');
      await permission.ask();
      expect(permission.phase()).toBe('asking');
      agentSays('pending');
      await vi.advanceTimersByTimeAsync(ADB_CONFIRM_POLL_MS + 10);
      expect(permission.waiting()).toBe(true);
      expect(permission.sheetOpen()).toBe(false);
    });

    it('an agent that does not tell the state keeps the notice, as before the field existed', async () => {
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      await permission.ask();
      await vi.advanceTimersByTimeAsync(0);
      expect(permission.waiting()).toBe(true);
    });

    it('survives a state that cannot be read while checking', async () => {
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      api.state.mockRejectedValue(new Error('sem rede'));
      await permission.ask();
      await vi.advanceTimersByTimeAsync(CONFIRM_TOTAL_MS + 10);
      expect(permission.phase()).toBe('noprompt');
    });

    it('proves the permission once after the accept, with one more list request', async () => {
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      agentSays('pending');
      await permission.ask();
      await vi.advanceTimersByTimeAsync(0);
      permission.observe('granted');
      await vi.advanceTimersByTimeAsync(0);
      expect(permission.waiting()).toBe(false);
      expect(permission.done()).toBe(true);
      expect(permission.needs()).toBe(false);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
      permission.observe('granted');
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(ADB_DONE_MS);
      expect(permission.done()).toBe(false);
    });

    it('holds the lease and the notice until the proof answers, then releases', async () => {
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      let answer!: () => void;
      api.refreshShortcuts.mockImplementationOnce(
        () => new Promise<void>((resolve) => (answer = resolve)),
      );
      agentSays('pending');
      await permission.ask();
      await vi.advanceTimersByTimeAsync(0);
      permission.observe('granted');
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
      expect(release).not.toHaveBeenCalled();
      expect(permission.waiting()).toBe(true);
      permission.observe('granted');
      expect(release).not.toHaveBeenCalled();
      answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(release).toHaveBeenCalledTimes(1);
      expect(permission.waiting()).toBe(false);
      expect(permission.done()).toBe(true);
    });

    it('releases the lease when the proof makes the TV ask again', async () => {
      api.refreshShortcuts.mockRejectedValue(unauthorized());
      agentSays('pending');
      await permission.ask();
      await vi.advanceTimersByTimeAsync(0);
      permission.observe('granted');
      await vi.advanceTimersByTimeAsync(0);
      expect(release).toHaveBeenCalledTimes(1);
      expect(permission.needs()).toBe(true);
    });

    it('leaving the screen during the proof releases the lease', async () => {
      api.refreshShortcuts.mockRejectedValueOnce(unauthorized());
      api.refreshShortcuts.mockImplementationOnce(() => new Promise<void>(() => undefined));
      agentSays('pending');
      await permission.ask();
      await vi.advanceTimersByTimeAsync(0);
      permission.observe('granted');
      await vi.advanceTimersByTimeAsync(0);
      permission.reset();
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('a prompt that another device asked for is never followed by a proof from this one', async () => {
      permission.observe('pending');
      permission.observe('granted');
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).not.toHaveBeenCalled();
    });

    it('a proof only runs after a tap on this device: expiring, dismissing or leaving disarms it', async () => {
      api.refreshShortcuts.mockRejectedValue(unauthorized());
      agentSays('pending');
      await permission.ask();
      await vi.advanceTimersByTimeAsync(0);
      permission.observe('missing', 'prompt_expired');
      permission.dismiss();
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      permission.observe('pending');
      permission.observe('granted');
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
    });

    it('needs no waiting when the TV already trusted the computer', async () => {
      permission.denied();
      await permission.ask();
      expect(permission.waiting()).toBe(false);
      expect(permission.sheetOpen()).toBe(false);
      expect(permission.needs()).toBe(false);
      expect(permission.done()).toBe(true);
    });

    it('tells a silent PC, an unreachable TV, another device at the address and any other failure apart', async () => {
      permission.denied();
      api.refreshShortcuts.mockRejectedValueOnce(failure(503, 'agent-offline'));
      await permission.ask();
      expect(permission.phase()).toBe('noanswer');
      expect(permission.sheetOpen()).toBe(true);
      api.refreshShortcuts.mockRejectedValueOnce(new HttpErrorResponse({ status: 0 }));
      await permission.ask();
      expect(permission.phase()).toBe('noanswer');
      api.refreshShortcuts.mockRejectedValueOnce(
        failure(502, 'command-failed', { agentError: 'adb_unreachable' }),
      );
      await permission.ask();
      expect(permission.phase()).toBe('unreachable');
      api.refreshShortcuts.mockRejectedValueOnce(
        failure(502, 'command-failed', { agentError: 'adb_device_changed' }),
      );
      await permission.ask();
      expect(permission.phase()).toBe('notfound');
      api.refreshShortcuts.mockRejectedValueOnce(failure(500, 'boom'));
      await permission.ask();
      expect(permission.phase()).toBe('failed');
      expect(permission.sheetOpen()).toBe(true);
    });

    it('ignores a second tap while it is asking', async () => {
      permission.denied();
      let finish: () => void = () => undefined;
      api.refreshShortcuts.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
      const first = permission.ask();
      void permission.ask();
      expect(permission.asking()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(leases.hold).toHaveBeenCalledOnce();
      finish();
      await first;
    });
  });
});
