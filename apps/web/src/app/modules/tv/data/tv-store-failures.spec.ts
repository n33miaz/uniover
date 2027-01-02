import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { TvPermissionService } from '../../../core/tv-permission/tv-permission.service';
import { FailureHelpService } from '../../../shared/ui/help-sheet/failure-help.service';
import { TvAccess } from './tv-access';
import { TvAdbPermission } from './tv-adb-permission';
import { TvStoreFailures, TvStoreFailuresHost } from './tv-store-failures';
import type { TvStatus } from './tv-store-status';

type HelpRequest = Parameters<FailureHelpService['open']>[0];

const failed = (status: number, body: object = {}): HttpErrorResponse =>
  new HttpErrorResponse({ status, error: body });
const commandFailed = (): HttpErrorResponse => failed(502, { agentError: 'x' });
const permissionNeeded = (): HttpErrorResponse =>
  failed(502, { agentError: 'tv_permission_needed' });

describe('TvStoreFailures', () => {
  let state: {
    started: boolean;
    status: TvStatus;
    byPhone: boolean;
    canSend: boolean;
    offline: boolean;
    reason: string | null;
    epoch: number;
    canEdit: boolean;
  };
  const host = {
    started: () => state.started,
    status: () => state.status,
    byPhone: () => state.byPhone,
    canSend: () => state.canSend,
    offline: () => state.offline,
    disabledReason: () => state.reason,
    begin: vi.fn(() => state.epoch),
    live: (epoch: number) => epoch === state.epoch,
    absorb: vi.fn(),
    askPermission: vi.fn(),
    refreshShortcuts: vi.fn(),
    canEditShortcuts: () => state.canEdit,
    reorder: vi.fn(),
  } satisfies TvStoreFailuresHost;

  const control = signal(true);
  const launch = signal(true);
  const current = signal<unknown>(null);
  const pending = signal<readonly unknown[]>([]);
  const refresh = vi.fn(() => Promise.resolve());
  const denied = vi.fn(() => false);
  const deviceChanged = vi.fn(() => false);
  const record = vi.fn();
  const open = vi.fn<(request: HelpRequest) => void>();
  let failures: TvStoreFailures;

  const request = (): HelpRequest => open.mock.lastCall![0];
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    vi.clearAllMocks();
    state = {
      started: true,
      status: 'ready' as TvStatus,
      byPhone: false,
      canSend: true,
      offline: false,
      reason: null,
      epoch: 1,
      canEdit: true,
    };
    control.set(true);
    launch.set(true);
    current.set(null);
    pending.set([]);
    denied.mockReturnValue(false);
    deviceChanged.mockReturnValue(false);
    TestBed.configureTestingModule({
      providers: [
        { provide: TvAccess, useValue: { control, launch } },
        { provide: TvAdbPermission, useValue: { denied, deviceChanged } },
        { provide: TvPermissionService, useValue: { current, pending, refresh } },
        { provide: ClientTelemetry, useValue: { record } },
        { provide: FailureHelpService, useValue: { open } },
      ],
    });
    failures = TestBed.runInInjectionContext(() => new TvStoreFailures(host));
  });

  describe('fail', () => {
    it('returns the failure, absorbs it, records it and opens help', () => {
      const failure = failures.fail(failed(504), 7);

      expect(failure.kind).toBe('timeout');
      expect(host.absorb).toHaveBeenCalledWith(failure, 7);
      expect(record).toHaveBeenCalledWith({
        kind: 'command-failure',
        module: 'tv',
        code: 'timeout',
      });
      expect(request()).toEqual({ kind: 'timeout', detail: failure.message, retry: undefined });
    });

    it.each([null, undefined, 'boom', new Error('x')])('treats %s as unknown', (error) => {
      expect(failures.fail(error, 0).kind).toBe('unknown');
      expect(request().kind).toBe('unknown');
    });

    it('has no advice about the network of the PC when the phone controls the TV', () => {
      const error = failed(502, { agentError: 'TV_UNREACHABLE' });
      failures.fail(error, 1);
      expect(request().kind).toBe('tv-off');
      state.byPhone = true;
      failures.fail(error, 2);
      expect(request().kind).toBe('unknown');
    });

    it('passes the context to the message', () => {
      const plain = failures.fail(failed(504), 1);
      const cleanup = failures.fail(failed(504), 2, 'cleanup');

      expect(cleanup.message).not.toBe(plain.message);
      expect(request().detail).toBe(cleanup.message);
    });

    it.each([
      ['network', failed(0)],
      ['timeout', failed(504)],
      ['agent-reconnecting', failed(503, { reconnecting: true })],
      ['command-failed', commandFailed()],
      ['unknown', failed(500)],
    ])('offers a retry for %s', (kind, error) => {
      const retry = vi.fn();

      expect(failures.fail(error, 0, undefined, retry).kind).toBe(kind);
      request().retry!();

      expect(retry).toHaveBeenCalledTimes(1);
    });

    it.each([400, 401, 403, 404, 409, 429])('offers no retry for status %i', (status) => {
      failures.fail(failed(status), 0, undefined, vi.fn());

      expect(request().retry).toBeUndefined();
    });

    it('offers no retry for a PC that is off', () => {
      failures.fail(failed(503, { type: 'problems/agent-offline' }), 0, undefined, vi.fn());

      expect(request().retry).toBeUndefined();
    });

    it('a server that is coming back is not the internet of the phone, and nothing is sent again', () => {
      const retry = vi.fn();
      failures.fail(
        new HttpErrorResponse({ status: 502, error: '<html></html>' }),
        0,
        'cleanup',
        retry,
      );

      expect(request().kind).toBe('server-returning');
      expect(retry).not.toHaveBeenCalled();
      request().retry!();
      expect(retry).toHaveBeenCalledTimes(1);
    });

    it('offers no retry when nothing can be sent', () => {
      state.canSend = false;

      failures.fail(failed(504), 0, undefined, vi.fn());

      expect(request().retry).toBeUndefined();
    });

    it('uses the given condition both to offer and to run the retry', () => {
      state.canSend = false;
      let can = true;
      const retry = vi.fn();
      failures.fail(failed(504), 0, undefined, retry, () => can);
      const offered = request().retry!;

      offered();
      can = false;
      offered();

      expect(retry).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledTimes(2);
    });

    it.each([
      ['adb_unauthorized', denied],
      ['adb_device_changed', deviceChanged],
    ])('opens no help when the ADB sheet handles %s', (agentError, handler) => {
      handler.mockReturnValue(true);

      failures.fail(failed(502, { agentError }), 0);

      expect(handler).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
    });

    it('explains a changed device in help when its sheet declines', () => {
      const failure = failures.fail(failed(502, { agentError: 'adb_device_changed' }), 0);

      expect(request().detail).toBe(failure.message);
    });

    it('retries a declined ADB permission by reading the shortcuts, not the action', () => {
      const retry = vi.fn();
      const failure = failures.fail(
        failed(502, { agentError: 'adb_unauthorized' }),
        0,
        undefined,
        retry,
      );

      expect(request().detail).not.toBe(failure.message);
      request().retry!();

      expect(host.refreshShortcuts).toHaveBeenCalledTimes(1);
      expect(retry).not.toHaveBeenCalled();
    });

    it.each([
      ['launch is not allowed', () => launch.set(false)],
      ['nothing can be sent', () => (state.canSend = false)],
    ])('offers no ADB retry when %s', (_, arrange) => {
      arrange();

      const failure = failures.fail(failed(502, { agentError: 'adb_unauthorized' }), 0);

      expect(request()).toEqual({ kind: 'unknown', detail: failure.message, retry: undefined });
    });
  });

  describe('TV still waiting for the permission', () => {
    beforeEach(() => (state.status = 'permission-needed'));

    it.each([commandFailed(), failed(504)])('asks for it instead of opening help (%#)', (error) => {
      failures.fail(error, 0);

      expect(host.askPermission).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
    });

    it('keeps a permission sheet that is already open', () => {
      current.set({});

      failures.fail(commandFailed(), 0);

      expect(host.askPermission).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });

    it('tells a view-only person why the buttons are off', () => {
      control.set(false);
      state.reason = 'why';

      failures.fail(commandFailed(), 0);

      expect(host.askPermission).not.toHaveBeenCalled();
      expect(request()).toEqual({ kind: 'unknown', detail: 'why' });
    });

    it('leaves other failures to the help sheet', () => {
      failures.fail(failed(0), 0);

      expect(host.askPermission).not.toHaveBeenCalled();
      expect(request().kind).toBe('network');
    });

    it('does nothing about the permission once the screen is closed', () => {
      state.started = false;

      failures.fail(commandFailed(), 0);

      expect(host.askPermission).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });
  });

  describe('tv_permission_needed from the agent', () => {
    it('reads the list and asks when a TV is pending', async () => {
      pending.set([{}]);

      failures.fail(permissionNeeded(), 0);
      await settle();

      expect(refresh).toHaveBeenCalledTimes(1);
      expect(host.askPermission).toHaveBeenCalledTimes(1);
      expect(open).not.toHaveBeenCalled();
    });

    it('falls back to help when the list has no TV', async () => {
      const failure = failures.fail(permissionNeeded(), 0);
      await settle();

      expect(host.askPermission).not.toHaveBeenCalled();
      expect(request()).toEqual({ kind: 'unknown', detail: failure.message });
    });

    it('drops the answer when the TV or account changed meanwhile', async () => {
      pending.set([{}]);

      failures.fail(permissionNeeded(), 0);
      state.epoch++;
      await settle();

      expect(host.askPermission).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });

    it.each([
      ['the person only views', () => control.set(false)],
      ['the screen is closed', () => (state.started = false)],
    ])('reads nothing when %s', (_, arrange) => {
      arrange();

      failures.fail(permissionNeeded(), 0);

      expect(refresh).not.toHaveBeenCalled();
    });
  });

  describe('reorderFailed', () => {
    it.each([
      [failed(0), 'network'],
      [failed(401), 'session'],
      [failed(429), 'rate-limited'],
    ])('says the cause of a known failure (%#)', (error, kind) => {
      failures.reorderFailed(error, ['a']);

      expect(request().kind).toBe(kind);
      expect(request().detail).not.toContain('ordem');
    });

    it.each([failed(500), failed(400), null])('says the order was not saved (%#)', (error) => {
      failures.reorderFailed(error, ['a']);

      expect(request().kind).toBe('unknown');
      expect(request().detail).toContain('ordem');
    });

    it('retries with the same ids, including none', () => {
      failures.reorderFailed(failed(0), []);
      request().retry!();

      expect(host.reorder).toHaveBeenCalledWith([]);
    });

    it.each([401, 429, 400])('offers no retry for status %i', (status) => {
      failures.reorderFailed(failed(status), ['a']);

      expect(request().retry).toBeUndefined();
    });

    it('offers no retry while the shortcuts cannot be edited', () => {
      state.canEdit = false;

      failures.reorderFailed(failed(0), ['a']);

      expect(request().retry).toBeUndefined();
    });

    it('explains instead of reordering when editing stops being possible', () => {
      failures.reorderFailed(failed(0), ['a']);
      state.canEdit = false;

      request().retry!();

      expect(host.reorder).not.toHaveBeenCalled();
      expect(open).toHaveBeenCalledTimes(2);
    });
  });

  describe('open', () => {
    it('opens the sheet on the control screen', () => {
      failures.open({ kind: 'unknown', detail: null });

      expect(open).toHaveBeenCalledWith({ kind: 'unknown', detail: null });
    });

    it('opens nothing after leaving the screen', () => {
      state.started = false;

      failures.open({ kind: 'unknown' });

      expect(open).not.toHaveBeenCalled();
    });

    it('opens nothing over the permission sheet', () => {
      current.set({});

      failures.open({ kind: 'unknown' });

      expect(open).not.toHaveBeenCalled();
    });
  });

  describe('blocked', () => {
    it('shows the disabled reason without a retry', () => {
      state.reason = 'why';

      failures.blocked();

      expect(request()).toEqual({ kind: 'unknown', detail: 'why', retry: undefined });
    });

    it('says the app is starting when there is no reason', () => {
      failures.blocked();

      expect(request().detail).toContain('iniciando');
    });

    it('reports the network when offline and guards the retry', () => {
      state.offline = true;
      const retry = vi.fn();

      failures.blocked(retry);
      request().retry!();

      expect(request().kind).toBe('network');
      expect(retry).toHaveBeenCalledTimes(1);
    });
  });

  describe('guardRetry', () => {
    it('takes the epoch when created and runs while it holds', () => {
      const retry = vi.fn();
      const guarded = failures.guardRetry(retry);

      expect(host.begin).toHaveBeenCalledTimes(1);
      guarded();

      expect(retry).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['the screen is closed', () => (state.started = false)],
      ['the TV or account changed', () => state.epoch++],
    ])('is silent when %s', (_, arrange) => {
      const retry = vi.fn();
      const guarded = failures.guardRetry(retry);
      arrange();

      guarded();

      expect(retry).not.toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });

    it('explains when nothing can be sent any more', () => {
      const retry = vi.fn();
      const guarded = failures.guardRetry(retry);
      state.canSend = false;
      state.reason = 'why';

      guarded();

      expect(retry).not.toHaveBeenCalled();
      expect(request()).toEqual({ kind: 'unknown', detail: 'why', retry: undefined });
    });
  });
});
