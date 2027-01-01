import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { PcChoice } from '../../../core/direct/pc-choice';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { PcApi } from './pc-api';
import { PcDirect } from './pc-direct';
import {
  CANCELLED,
  COUNTDOWN_GONE_PROBLEM,
  DEVICE_PENDING_PROBLEM,
  DEVICE_UNKNOWN_PROBLEM,
  PcFailure,
  PcFailureKind,
} from './pc-failure';
import { AccountChanged } from './pc-store-held-keys';
import { ABANDONED_NOTICE_MS, APPROVAL_ECHO_MS, PcStoreNotices } from './pc-store-notices';

function problem(status: number, type: string): HttpErrorResponse {
  return new HttpErrorResponse({ status, error: { type: `https://errors.test/${type}` } });
}

const pending = () => problem(403, DEVICE_PENDING_PROBLEM);
const unknownDevice = () => problem(403, DEVICE_UNKNOWN_PROBLEM);
const countdownGone = () => problem(409, COUNTDOWN_GONE_PROBLEM);
const failure = (kind: PcFailureKind): PcFailure => ({ kind, message: kind });

describe('PcStoreNotices', () => {
  let scope: string;
  let chosen: string | null;
  let canSend: boolean;
  let offline: boolean;
  let direct: boolean;
  const waitsForAccept = signal(false);
  const reread = vi.fn();
  const record = vi.fn();
  const retryNow = vi.fn();
  const done = vi.fn();
  const begin = vi.fn(() => done);
  const power = vi.fn<(...args: unknown[]) => Promise<void>>();
  const pointer = vi.fn<(x: number, y: number) => Promise<void>>();
  let notices: PcStoreNotices;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    power.mockReset().mockResolvedValue(undefined);
    pointer.mockReset().mockResolvedValue(undefined);
    scope = 'a';
    chosen = null;
    canSend = true;
    offline = false;
    direct = false;
    waitsForAccept.set(false);
    TestBed.configureTestingModule({
      providers: [
        { provide: PcApi, useValue: { power, pointer } },
        { provide: PcDirect, useValue: { canUse: () => direct, retryNow, waitsForAccept } },
        { provide: PcChoice, useValue: { scope: () => scope, id: () => chosen } },
        { provide: SlowCommandWatch, useValue: { begin } },
        { provide: ClientTelemetry, useValue: { record } },
      ],
    });
    notices = TestBed.runInInjectionContext(
      () => new PcStoreNotices({ canSend: () => canSend, offline: () => offline, reread }),
    );
  });

  afterEach(() => vi.useRealTimers());

  const ok = () => Promise.resolve();
  const fail = (error: unknown) => () => Promise.reject(error);

  async function approve(): Promise<PcFailure | null> {
    const answer = notices.requestApproval();
    await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS);
    return answer;
  }

  describe('blocked and command', () => {
    it('tells a disconnected PC apart from no PC with the control on', () => {
      expect(notices.blocked().kind).toBe('unavailable');
      offline = true;
      expect(notices.blocked().kind).toBe('offline');
    });

    it('does not call anything nor show a notice when nothing can be sent', async () => {
      canSend = false;
      const call = vi.fn(ok);

      expect((await notices.command(call))?.kind).toBe('unavailable');
      expect(call).not.toHaveBeenCalled();
      expect(begin).not.toHaveBeenCalled();
      expect(notices.notice()).toBeNull();
    });

    it('runs the call when it can be sent', async () => {
      const call = vi.fn(ok);

      expect(await notices.command(call)).toBeNull();
      expect(call).toHaveBeenCalledTimes(1);
    });
  });

  describe('run', () => {
    it('watches the call as a slow command and ends the watch on both outcomes', async () => {
      await notices.run(ok);
      await notices.run(fail(new Error('boom')));

      expect(begin).toHaveBeenCalledWith('pc');
      expect(done).toHaveBeenCalledTimes(2);
    });

    it('shows and returns the failure of a call', async () => {
      const result = await notices.run(fail(new HttpErrorResponse({ status: 0 })));

      expect(result?.kind).toBe('network');
      expect(notices.notice()).toBe(result);
    });

    it('cancels without a notice on AccountChanged', async () => {
      expect(await notices.run(fail(new AccountChanged()))).toBe(CANCELLED);
      expect(notices.notice()).toBeNull();
      expect(record).not.toHaveBeenCalled();
    });

    it('cancels a failure that arrives under another scope', async () => {
      const result = await notices.run(() => {
        scope = 'b';
        return Promise.reject(pending());
      });

      expect(result).toBe(CANCELLED);
      expect(notices.notice()).toBeNull();
    });

    it('clears on success the failure that was on screen', async () => {
      notices.noteFailure(failure('failed'));

      await notices.run(ok);

      expect(notices.notice()).toBeNull();
    });

    it('keeps a pending approval, a newer failure and the notice of another scope', async () => {
      const approval = failure('device-pending');
      notices.noteFailure(approval);
      await notices.run(ok);
      expect(notices.notice()).toBe(approval);

      const newer = failure('timeout');
      notices.noteFailure(failure('failed'));
      await notices.run(async () => notices.noteFailure(newer));
      expect(notices.notice()).toBe(newer);

      await notices.run(async () => {
        scope = 'b';
      });
      expect(notices.notice()).toBe(newer);
    });
  });

  describe('noteFailure', () => {
    it.each([false, true])('records the failure with the transport (direct: %s)', (usable) => {
      direct = usable;

      notices.noteFailure(failure('failed'));

      expect(record).toHaveBeenCalledWith({
        kind: 'command-failure',
        module: 'pc',
        code: 'failed',
        transport: usable ? 'direct' : 'cloud',
      });
    });

    it('records a quiet failure without showing it', () => {
      notices.noteFailure(failure('failed'), true);

      expect(notices.notice()).toBeNull();
      expect(record).toHaveBeenCalledTimes(1);
    });

    it('does not record a cancelled one', () => {
      notices.noteFailure(CANCELLED);

      expect(record).not.toHaveBeenCalled();
    });

    it.each(['offline', 'unavailable', 'key-unsupported'] as const)('rereads on %s', (kind) => {
      notices.noteFailure(failure(kind));

      expect(reread).toHaveBeenCalledTimes(1);
    });

    it('rereads on not-found only when a PC was chosen', () => {
      notices.noteFailure(failure('not-found'));
      expect(reread).not.toHaveBeenCalled();

      chosen = 'pc-1';
      notices.noteFailure(failure('not-found'));
      expect(reread).toHaveBeenCalledTimes(1);
    });

    it('does not reread on other failures', () => {
      notices.noteFailure(failure('timeout'));

      expect(reread).not.toHaveBeenCalled();
    });
  });

  describe('accept on the PC', () => {
    const ACCEPT = { kind: 'locked', message: 'Aceite no PC', acceptOnPc: true };
    const refused = () =>
      new HttpErrorResponse({ status: 502, error: { agentError: 'accept_on_pc' } });

    it('shows while the channel says the PC waits, whatever the pointer does', () => {
      waitsForAccept.set(true);
      expect(notices.notice()).toEqual(ACCEPT);

      notices.moved();
      expect(notices.notice()).toEqual(ACCEPT);

      waitsForAccept.set(false);
      expect(notices.notice()).toBeNull();
    });

    it('takes the refused command away with it when the PC no longer waits', async () => {
      waitsForAccept.set(true);
      TestBed.tick();
      await notices.run(fail(refused()));

      waitsForAccept.set(false);
      TestBed.tick();

      expect(notices.notice()).toBeNull();
    });

    it('leaves another failure on screen when the PC no longer waits', () => {
      waitsForAccept.set(true);
      TestBed.tick();
      const other = failure('offline');
      notices.noteFailure(other);
      expect(notices.notice()).toEqual(ACCEPT);

      waitsForAccept.set(false);
      TestBed.tick();

      expect(notices.notice()).toBe(other);
    });

    it('with the code alone stays through movements until a command works', async () => {
      expect(await notices.run(fail(refused()))).toEqual(ACCEPT);
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ code: 'accept-on-pc' }));
      TestBed.tick();
      notices.moved();
      expect(notices.notice()).toEqual(ACCEPT);

      await notices.run(ok);

      expect(notices.notice()).toBeNull();
    });

    it('does not cover the approval of this phone, which has its own way to ask again', () => {
      const approval = failure('device-pending');
      notices.noteFailure(approval);

      waitsForAccept.set(true);

      expect(notices.notice()).toBe(approval);
    });
  });

  describe('moved and discard', () => {
    it('clears a common notice on a movement', () => {
      notices.noteFailure(failure('failed'));

      notices.moved();

      expect(notices.notice()).toBeNull();
    });

    it('drops the notice on discard, even a sticky one', () => {
      notices.abandoned();

      notices.discard();

      expect(notices.notice()).toBeNull();
    });
  });

  describe('abandoned', () => {
    it('shows a timeout with the default or the given message', () => {
      expect(notices.abandoned()).toEqual({
        kind: 'timeout',
        message: expect.stringContaining('não foi enviado'),
      });
      expect(notices.abandoned('other').message).toBe('other');
      expect(notices.notice()?.message).toBe('other');
    });

    it('survives movements and successes until its time is up', async () => {
      const shown = notices.abandoned();

      notices.moved();
      await notices.run(ok);
      vi.advanceTimersByTime(ABANDONED_NOTICE_MS - 1);
      expect(notices.notice()).toBe(shown);

      vi.advanceTimersByTime(1);
      expect(notices.notice()).toBeNull();
    });

    it('is replaced by a newer failure, which its timer leaves alone', () => {
      notices.abandoned();
      const newer = failure('failed');
      notices.noteFailure(newer);

      vi.advanceTimersByTime(ABANDONED_NOTICE_MS);

      expect(notices.notice()).toBe(newer);
    });

    it('lets only the timer of the latest one clear it', () => {
      notices.abandoned('first');
      vi.advanceTimersByTime(ABANDONED_NOTICE_MS - 1);
      const second = notices.abandoned('second');

      vi.advanceTimersByTime(1);
      expect(notices.notice()).toBe(second);

      vi.advanceTimersByTime(ABANDONED_NOTICE_MS - 1);
      expect(notices.notice()).toBeNull();
    });

    it('leaves the screen empty when discarded before its time is up', () => {
      notices.abandoned();
      notices.discard();

      vi.advanceTimersByTime(ABANDONED_NOTICE_MS);

      expect(notices.notice()).toBeNull();
    });
  });

  describe('requestApproval', () => {
    it('probes the control twice, then clears the notice and retries the direct link', async () => {
      notices.noteFailure(failure('device-pending'));

      const answer = notices.requestApproval();
      await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS - 1);
      expect(pointer).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(await answer).toBeNull();
      expect(pointer.mock.calls).toEqual([
        [0, 0],
        [0, 0],
      ]);
      expect(power).not.toHaveBeenCalled();
      expect(notices.notice()).toBeNull();
      expect(retryNow).toHaveBeenCalledTimes(1);
    });

    it('stops at the first failure', async () => {
      pointer.mockRejectedValue(unknownDevice());

      expect((await approve())?.kind).toBe('device-unknown');
      expect(pointer).toHaveBeenCalledTimes(1);
      expect(retryNow).not.toHaveBeenCalled();
    });

    it('returns the failure of the second probe', async () => {
      pointer.mockResolvedValueOnce(undefined).mockRejectedValueOnce(pending());

      expect((await approve())?.kind).toBe('device-pending');
      expect(notices.notice()?.kind).toBe('device-pending');
      expect(retryNow).not.toHaveBeenCalled();
    });

    it('answers blocked without sending when nothing can be sent', async () => {
      canSend = false;

      expect((await approve())?.kind).toBe('unavailable');
      expect(pointer).not.toHaveBeenCalled();
    });

    it.each(['succeeds', 'fails'])(
      'cancels when the scope changes while a send %s',
      async (outcome) => {
        pointer.mockImplementation(async () => {
          scope = 'b';
          if (outcome === 'fails') throw pending();
        });

        expect(await approve()).toBe(CANCELLED);
        expect(pointer).toHaveBeenCalledTimes(1);
        expect(notices.notice()).toBeNull();
      },
    );

    it('cancels when the scope changes during the wait', async () => {
      const answer = notices.requestApproval();
      await vi.advanceTimersByTimeAsync(0);
      scope = 'b';
      await vi.advanceTimersByTimeAsync(APPROVAL_ECHO_MS);

      expect(await answer).toBe(CANCELLED);
      expect(pointer).toHaveBeenCalledTimes(1);
      expect(retryNow).not.toHaveBeenCalled();
    });

    it('asks for power after a power command, taking a finished countdown as allowed', async () => {
      power.mockRejectedValue(countdownGone());
      await notices.powerCommand(fail(unknownDevice()));

      expect(await approve()).toBeNull();
      expect(power).toHaveBeenCalledTimes(2);
      expect(power).toHaveBeenCalledWith('CANCEL_SHUTDOWN', false, expect.any(String));
      expect(pointer).not.toHaveBeenCalled();

      await approve();
      expect(pointer).toHaveBeenCalledTimes(2);
    });

    it('keeps asking for power while the PC still waits', async () => {
      power.mockRejectedValue(pending());
      await notices.powerCommand(fail(pending()));

      await approve();
      await approve();

      expect(power).toHaveBeenCalledTimes(2);
      expect(pointer).not.toHaveBeenCalled();
    });

    it('reports a countdown-gone answer to a control probe as a failure', async () => {
      pointer.mockRejectedValue(countdownGone());

      expect((await approve())?.kind).toBe('countdown-gone');
    });
  });

  describe('powerCommand', () => {
    it('goes back to the control once a power command is not waiting', async () => {
      await notices.powerCommand(fail(pending()));
      await notices.powerCommand(ok);

      await approve();

      expect(power).not.toHaveBeenCalled();
    });

    it('goes back to the control after a newer failure waits for approval', async () => {
      await notices.powerCommand(fail(pending()));
      notices.noteFailure(failure('device-pending'));

      await approve();

      expect(power).not.toHaveBeenCalled();
    });

    it('goes back to the control on discard', async () => {
      await notices.powerCommand(fail(pending()));
      notices.discard();

      await approve();

      expect(power).not.toHaveBeenCalled();
    });

    it('leaves the approval alone when the scope changes during the command', async () => {
      await notices.powerCommand(fail(pending()));
      await notices.powerCommand(async () => {
        scope = 'b';
      });

      await approve();

      expect(power).toHaveBeenCalled();
    });
  });
});
