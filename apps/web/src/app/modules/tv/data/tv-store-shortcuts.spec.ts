import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { TvTransport } from './transport/tv-transport';
import { TvAccess } from './tv-access';
import { TvAdbPermission } from './tv-adb-permission';
import { TvApi } from './tv-api';
import { TV_CONFIG } from './tv-config';
import { adbNoPromptMessage } from './tv-errors';
import { TvSelection } from './tv-selection';
import {
  QUIET_SHORTCUTS_REFRESH_MS,
  TvStoreShortcuts,
  type TvStoreShortcutsHost,
} from './tv-store-shortcuts';
import type { TvShortcut } from './tv-types';

const SKELETON_MS = 200;
const TIMEOUT_MS = 5_000;

function shortcut(id: string, position: number, extra: Partial<TvShortcut> = {}): TvShortcut {
  return {
    id,
    position,
    package: `app.${id}`,
    customLabel: null,
    tvLabel: id.toUpperCase(),
    enabled: true,
    installed: true,
    iconDataUri: null,
    ...extra,
  } as TvShortcut;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const ids = (list: readonly TvShortcut[] | null) => list?.map((item) => item.id);

function setup() {
  const api = {
    launch: vi.fn().mockResolvedValue(undefined),
    refreshShortcuts: vi.fn().mockResolvedValue(undefined),
    shortcuts: vi.fn().mockResolvedValue([] as TvShortcut[]),
    updateShortcut: vi.fn(),
    reorderShortcuts: vi.fn(),
  };
  const access = { launch: vi.fn(() => true), editShortcuts: vi.fn(() => true) };
  const slowDone = vi.fn();
  const slow = { begin: vi.fn(() => slowDone) };
  const transport = { carriesByPhone: vi.fn(() => false) };
  const selected = vi.fn((): { id: string } | null => ({ id: 'tv-1' }));
  const adb = {
    needs: vi.fn(() => false),
    arm: vi.fn(),
    disarm: vi.fn(),
    confirmed: vi.fn(),
    prompted: vi.fn((onUnconfirmed: () => void) => {
      void onUnconfirmed;
      return true;
    }),
  };

  TestBed.configureTestingModule({
    providers: [
      { provide: TvApi, useValue: api },
      { provide: TvAccess, useValue: access },
      { provide: SlowCommandWatch, useValue: slow },
      { provide: TvTransport, useValue: transport },
      { provide: TvSelection, useValue: { selected } },
      { provide: TvAdbPermission, useValue: adb },
      {
        provide: TV_CONFIG,
        useValue: { skeletonDelayMs: SKELETON_MS, readTimeoutMs: TIMEOUT_MS },
      },
    ],
  });

  // Plain flags: a test changes them to move the account, the epoch or the connection.
  const flags = {
    account: true,
    waking: false,
    editable: true,
    canSend: true,
    ready: true,
    byPhone: false,
    epoch: 0,
  };
  let order = 0;
  const failures = {
    fail: vi.fn(),
    open: vi.fn(),
    guardRetry: vi.fn((retry: () => void) => retry),
  };
  const host = {
    currentAccount: () => flags.account,
    waking: () => flags.waking,
    editable: () => flags.editable,
    begin: () => flags.epoch,
    live: (epoch: number) => epoch === flags.epoch,
    ticket: () => ++order,
    save: vi.fn(),
    blocked: vi.fn(),
    failed: vi.fn(),
    reorderFailed: vi.fn(),
    failures,
    canSend: () => flags.canSend,
    ready: () => flags.ready,
    byPhone: () => flags.byPhone,
    presence: vi.fn().mockResolvedValue(undefined),
    sent: vi.fn(),
    notify: vi.fn(),
    reachable: () => false,
    pcTellsApps: () => false,
    relist: vi.fn(),
  } satisfies TvStoreShortcutsHost;

  const shortcuts = TestBed.runInInjectionContext(() => new TvStoreShortcuts(host));
  return {
    shortcuts,
    host,
    flags,
    api,
    access,
    slow,
    slowDone,
    transport,
    selected,
    adb,
    failures,
  };
}

describe('TvStoreShortcuts', () => {
  afterEach(() => vi.useRealTimers());

  describe('the first reading', () => {
    it('shows the waiting shape after a short delay and then the failure after the deadline', () => {
      vi.useFakeTimers();
      const { shortcuts } = setup();

      shortcuts.expect();
      vi.advanceTimersByTime(SKELETON_MS - 1);
      expect(shortcuts.loading()).toBe(false);
      vi.advanceTimersByTime(1);
      expect(shortcuts.loading()).toBe(true);
      expect(shortcuts.failed()).toBe(false);

      vi.advanceTimersByTime(TIMEOUT_MS);
      expect(shortcuts.loading()).toBe(false);
      expect(shortcuts.failed()).toBe(true);

      shortcuts.settle();
      expect(shortcuts.failed()).toBe(false);
    });

    it('does not count the deadline while the server is waking', () => {
      vi.useFakeTimers();
      const { shortcuts, flags } = setup();
      flags.waking = true;

      shortcuts.expect();
      vi.advanceTimersByTime(TIMEOUT_MS * 3);
      expect(shortcuts.failed()).toBe(false);

      flags.waking = false;
      vi.advanceTimersByTime(TIMEOUT_MS);
      expect(shortcuts.failed()).toBe(true);
    });

    it('waits for nothing when a list is already there', () => {
      vi.useFakeTimers();
      const { shortcuts } = setup();
      shortcuts.restore([]);

      shortcuts.expect();
      vi.advanceTimersByTime(TIMEOUT_MS * 2);

      expect(shortcuts.loading()).toBe(false);
      expect(shortcuts.failed()).toBe(false);
    });

    it('hides list, waiting shape and failure from another account, keeping what is known', () => {
      vi.useFakeTimers();
      const { shortcuts, flags } = setup();
      flags.account = false;
      shortcuts.expect();
      vi.advanceTimersByTime(SKELETON_MS);
      expect(shortcuts.loading()).toBe(false);
      vi.advanceTimersByTime(TIMEOUT_MS);
      expect(shortcuts.failed()).toBe(false);

      const list = [shortcut('a', 1)];
      shortcuts.restore(list);
      expect(shortcuts.list()).toBeNull();
      expect(shortcuts.known()).toEqual(list);
    });
  });

  describe('receiving lists', () => {
    it('applies and saves the list, and forgets it on demand', () => {
      const { shortcuts, host } = setup();
      const list = [shortcut('a', 1)];

      shortcuts.receive(list);
      expect(shortcuts.list()).toEqual(list);
      expect(host.save).toHaveBeenCalledExactlyOnceWith(list);

      shortcuts.forget();
      expect(shortcuts.list()).toBeNull();
    });

    it('keeps a known icon only for the same app, and takes a new one from the TV', () => {
      const { shortcuts } = setup();
      shortcuts.receive([
        shortcut('a', 1, { iconDataUri: 'data:a' }),
        shortcut('b', 2, { iconDataUri: 'data:b' }),
        shortcut('c', 3, { iconDataUri: 'data:c' }),
      ]);

      shortcuts.receive([
        shortcut('a', 1),
        shortcut('b', 2, { package: 'app.other' }),
        shortcut('c', 3, { iconDataUri: 'data:new' }),
        shortcut('d', 4),
      ]);

      expect(shortcuts.list()?.map((item) => item.iconDataUri)).toEqual([
        'data:a',
        null,
        'data:new',
        null,
      ]);
    });
  });

  describe('opening an app', () => {
    it('signals presence, sends by shortcut id and tells it opened', async () => {
      const { shortcuts, host, api, slowDone } = setup();

      await expect(shortcuts.launch(shortcut('a', 1, { enabled: false }))).resolves.toBe(true);

      expect(host.sent).toHaveBeenCalledOnce();
      expect(host.presence).toHaveBeenCalledOnce();
      expect(api.launch).toHaveBeenCalledExactlyOnceWith('a');
      expect(host.notify).toHaveBeenCalledOnce();
      expect(slowDone).toHaveBeenCalledOnce();
    });

    it('sends the package when the phone controls the TV, with no agent presence', async () => {
      const { shortcuts, host, flags, api, transport } = setup();
      flags.byPhone = true;
      transport.carriesByPhone.mockReturnValue(true);

      await shortcuts.launch(shortcut('a', 1));

      expect(host.presence).not.toHaveBeenCalled();
      expect(api.launch).toHaveBeenCalledExactlyOnceWith('a', 'app.a');
    });

    it.each([
      ['the command cannot be sent', (t: ReturnType<typeof setup>) => (t.flags.canSend = false)],
      [
        'the account may not launch',
        (t: ReturnType<typeof setup>) => t.access.launch.mockReturnValue(false),
      ],
      ['the TV list is not there yet', (t: ReturnType<typeof setup>) => (t.flags.ready = false)],
    ])('does nothing when %s', async (_case, arrange) => {
      const t = setup();
      arrange(t);

      await expect(t.shortcuts.launch(shortcut('a', 1))).resolves.toBe(false);
      await expect(t.shortcuts.refresh()).resolves.toBe(false);

      expect(t.host.sent).not.toHaveBeenCalled();
      expect(t.api.launch).not.toHaveBeenCalled();
      expect(t.api.refreshShortcuts).not.toHaveBeenCalled();
    });

    it('does not open an app that is no longer installed', async () => {
      const { shortcuts, api } = setup();

      await expect(shortcuts.launch(shortcut('a', 1, { installed: false }))).resolves.toBe(false);

      expect(api.launch).not.toHaveBeenCalled();
    });

    it('does not send when the TV changed during the presence signal', async () => {
      const { shortcuts, host, flags, api, slowDone } = setup();
      host.presence.mockImplementation(async () => {
        flags.epoch++;
      });

      await expect(shortcuts.launch(shortcut('a', 1))).resolves.toBe(false);

      expect(api.launch).not.toHaveBeenCalled();
      expect(slowDone).toHaveBeenCalledOnce();
    });

    it('stays silent about a success that arrives after the TV changed', async () => {
      const { shortcuts, host, flags, api } = setup();
      api.launch.mockImplementation(async () => {
        flags.epoch++;
      });

      await expect(shortcuts.launch(shortcut('a', 1))).resolves.toBe(true);

      expect(host.notify).not.toHaveBeenCalled();
    });

    it('reports a failure with a retry that sends the same app again', async () => {
      const { shortcuts, api, failures } = setup();
      const error = new Error('refused');
      api.launch.mockRejectedValueOnce(error);

      await expect(shortcuts.launch(shortcut('a', 1))).resolves.toBe(false);

      expect(failures.fail).toHaveBeenCalledExactlyOnceWith(
        error,
        1,
        undefined,
        expect.any(Function),
      );
      (failures.fail.mock.calls[0][3] as () => void)();
      await vi.waitFor(() => expect(api.launch).toHaveBeenCalledTimes(2));
    });

    it('ignores a failure of the previous TV', async () => {
      const { shortcuts, flags, api, failures } = setup();
      api.launch.mockImplementation(async () => {
        flags.epoch++;
        throw new Error('late');
      });

      await expect(shortcuts.launch(shortcut('a', 1))).resolves.toBe(false);

      expect(failures.fail).not.toHaveBeenCalled();
    });
  });

  describe('refreshing the list', () => {
    const adbRefused = () =>
      new HttpErrorResponse({ status: 502, error: { agentError: 'adb_unauthorized' } });

    it('asks the TV, applies the list and tells it was updated', async () => {
      const { shortcuts, host, api, adb, slowDone } = setup();
      api.shortcuts.mockResolvedValue([shortcut('a', 1)]);

      await expect(shortcuts.refresh()).resolves.toBe(true);

      expect(ids(shortcuts.list())).toEqual(['a']);
      expect(adb.arm).toHaveBeenCalledOnce();
      expect(adb.confirmed).toHaveBeenCalledOnce();
      expect(host.notify).toHaveBeenCalledOnce();
      expect(slowDone).toHaveBeenCalledOnce();
    });

    it('is silent and unflagged when quiet', async () => {
      const { shortcuts, host, adb, slow } = setup();

      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(true);

      expect(host.notify).not.toHaveBeenCalled();
      expect(adb.arm).not.toHaveBeenCalled();
      expect(slow.begin).not.toHaveBeenCalled();
    });

    it('asks quietly again only when the whole interval passed, per TV', async () => {
      vi.useFakeTimers();
      const { shortcuts, api, selected } = setup();

      await shortcuts.refresh({ quiet: true });
      vi.advanceTimersByTime(QUIET_SHORTCUTS_REFRESH_MS - 1);
      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(false);
      vi.advanceTimersByTime(1);
      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(true);

      selected.mockReturnValue({ id: 'tv-2' });
      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(true);
      selected.mockReturnValue(null);
      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(true);
      expect(api.refreshShortcuts).toHaveBeenCalledTimes(4);
    });

    it('does not count a quiet reading that failed', async () => {
      const { shortcuts, api } = setup();
      api.refreshShortcuts.mockRejectedValueOnce(new Error('down'));

      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(false);
      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(true);
      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(false);

      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
    });

    it('honours a custom quiet interval, including zero', async () => {
      const { shortcuts, api } = setup();

      await shortcuts.refresh();
      await expect(shortcuts.refresh({ quiet: true, quietIntervalMs: 0 })).resolves.toBe(true);

      expect(api.refreshShortcuts).toHaveBeenCalledTimes(2);
    });

    it('does not ask quietly while the permission is missing', async () => {
      const { shortcuts, api, adb } = setup();
      adb.needs.mockReturnValue(true);

      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(false);

      expect(api.refreshShortcuts).not.toHaveBeenCalled();
    });

    it('drops a list that arrives after the TV changed', async () => {
      const { shortcuts, host, flags, api, adb } = setup();
      api.shortcuts.mockImplementation(async () => {
        flags.epoch++;
        return [shortcut('a', 1)];
      });

      await expect(shortcuts.refresh()).resolves.toBe(true);

      expect(shortcuts.list()).toBeNull();
      expect(adb.confirmed).not.toHaveBeenCalled();
      expect(host.notify).not.toHaveBeenCalled();
    });

    it('shows nothing when a quiet reading fails', async () => {
      const { shortcuts, api, adb, failures } = setup();
      api.refreshShortcuts.mockRejectedValue(new Error('down'));

      await expect(shortcuts.refresh({ quiet: true })).resolves.toBe(false);

      expect(failures.fail).not.toHaveBeenCalled();
      expect(adb.disarm).not.toHaveBeenCalled();
    });

    it('only disarms when the failure belongs to the previous TV', async () => {
      const { shortcuts, flags, api, adb, failures } = setup();
      api.refreshShortcuts.mockImplementation(async () => {
        flags.epoch++;
        throw new Error('late');
      });

      await expect(shortcuts.refresh()).resolves.toBe(false);

      expect(adb.disarm).toHaveBeenCalledOnce();
      expect(failures.fail).not.toHaveBeenCalled();
    });

    it('reports another failure with a retry', async () => {
      const { shortcuts, api, adb, failures } = setup();
      const error = new Error('down');
      api.refreshShortcuts.mockRejectedValueOnce(error);

      await expect(shortcuts.refresh()).resolves.toBe(false);

      expect(adb.disarm).toHaveBeenCalledOnce();
      expect(failures.fail).toHaveBeenCalledExactlyOnceWith(
        error,
        1,
        undefined,
        expect.any(Function),
      );
      (failures.fail.mock.calls[0][3] as () => void)();
      await vi.waitFor(() => expect(api.refreshShortcuts).toHaveBeenCalledTimes(2));
    });

    it('falls back to the failure sheet when the permission prompt is not taken', async () => {
      const { shortcuts, api, adb, failures } = setup();
      adb.prompted.mockReturnValue(false);
      api.refreshShortcuts.mockRejectedValue(adbRefused());

      await shortcuts.refresh();

      expect(adb.disarm).toHaveBeenCalledOnce();
      expect(failures.fail).toHaveBeenCalledOnce();
    });

    it('explains, with a retry, when the TV never showed the permission prompt', async () => {
      const { shortcuts, api, adb, failures } = setup();
      api.refreshShortcuts.mockRejectedValueOnce(adbRefused());

      await expect(shortcuts.refresh()).resolves.toBe(false);
      expect(failures.fail).not.toHaveBeenCalled();
      expect(adb.disarm).not.toHaveBeenCalled();

      adb.prompted.mock.calls[0][0]();
      expect(failures.open).toHaveBeenCalledExactlyOnceWith({
        kind: 'unknown',
        detail: adbNoPromptMessage(),
        retry: expect.any(Function),
      });
      (failures.open.mock.calls[0][0] as { retry: () => void }).retry();
      await vi.waitFor(() => expect(api.refreshShortcuts).toHaveBeenCalledTimes(2));
    });

    it('does not explain a missing prompt after the TV changed', async () => {
      const { shortcuts, flags, api, adb, failures } = setup();
      api.refreshShortcuts.mockRejectedValue(adbRefused());
      await shortcuts.refresh();

      flags.epoch++;
      adb.prompted.mock.calls[0][0]();

      expect(failures.open).not.toHaveBeenCalled();
    });
  });

  describe('editing a shortcut', () => {
    it('replaces only the edited shortcut with what the server returned', async () => {
      const { shortcuts, api } = setup();
      shortcuts.receive([shortcut('a', 1), shortcut('b', 2)]);
      api.updateShortcut.mockResolvedValue(shortcut('b', 2, { customLabel: 'Films' }));

      await expect(shortcuts.update('b', { customLabel: 'Films' })).resolves.toBe(true);

      expect(api.updateShortcut).toHaveBeenCalledWith('b', { customLabel: 'Films' });
      expect(shortcuts.list()?.map((item) => item.customLabel)).toEqual([null, 'Films']);
    });

    it('keeps no list when there was none', async () => {
      const { shortcuts, api } = setup();
      api.updateShortcut.mockResolvedValue(shortcut('a', 1));

      await expect(shortcuts.update('a', { enabled: false })).resolves.toBe(true);

      expect(shortcuts.list()).toBeNull();
    });

    it('does nothing without the permission to edit', async () => {
      const { shortcuts, host, access, api } = setup();
      access.editShortcuts.mockReturnValue(false);

      await expect(shortcuts.update('a', {})).resolves.toBe(false);
      await expect(shortcuts.reorder(['a'])).resolves.toBe(false);

      expect(host.blocked).not.toHaveBeenCalled();
      expect(api.updateShortcut).not.toHaveBeenCalled();
      expect(api.reorderShortcuts).not.toHaveBeenCalled();
    });

    it('says why it cannot edit now, and the retry sends it once it can', async () => {
      const { shortcuts, host, flags, api } = setup();
      api.updateShortcut.mockResolvedValue(shortcut('a', 1));
      flags.editable = false;

      await expect(shortcuts.update('a', { enabled: true })).resolves.toBe(false);
      expect(api.updateShortcut).not.toHaveBeenCalled();

      flags.editable = true;
      host.blocked.mock.calls[0][0]();
      await vi.waitFor(() =>
        expect(api.updateShortcut).toHaveBeenCalledExactlyOnceWith('a', { enabled: true }),
      );
    });

    it('reports a refused edit with a retry', async () => {
      const { shortcuts, host, api } = setup();
      const error = new Error('refused');
      api.updateShortcut.mockRejectedValue(error);

      await expect(shortcuts.update('a', {})).resolves.toBe(false);

      expect(host.failed).toHaveBeenCalledExactlyOnceWith(error, 1, expect.any(Function));
      host.failed.mock.calls[0][2]();
      await vi.waitFor(() => expect(api.updateShortcut).toHaveBeenCalledTimes(2));
    });

    it('ignores the answer of the previous TV, accepted or refused', async () => {
      const { shortcuts, host, flags, api } = setup();
      shortcuts.receive([shortcut('a', 1)]);
      api.updateShortcut.mockImplementationOnce(async () => {
        flags.epoch++;
        return shortcut('a', 1, { customLabel: 'x' });
      });
      api.updateShortcut.mockImplementationOnce(async () => {
        flags.epoch++;
        throw new Error('late');
      });

      await expect(shortcuts.update('a', {})).resolves.toBe(true);
      await expect(shortcuts.update('a', {})).resolves.toBe(false);

      expect(shortcuts.list()?.[0].customLabel).toBeNull();
      expect(host.failed).not.toHaveBeenCalled();
    });
  });

  describe('reordering', () => {
    const start = [shortcut('a', 1), shortcut('b', 2), shortcut('c', 3)];
    const confirmedList = (order: readonly string[]) =>
      order.map((id, index) => shortcut(id, index + 1));

    function withList() {
      const t = setup();
      t.shortcuts.receive(start);
      t.host.save.mockClear();
      return t;
    }

    it.each([
      ['an id is missing', ['a', 'b']],
      ['an id is unknown', ['a', 'b', 'z']],
      ['an id is repeated', ['a', 'a', 'b']],
      ['the order is empty', []],
    ])('refuses an order where %s', async (_case, order) => {
      const { shortcuts, api } = withList();

      await expect(shortcuts.reorder(order)).resolves.toBe(false);

      expect(api.reorderShortcuts).not.toHaveBeenCalled();
      expect(ids(shortcuts.list())).toEqual(['a', 'b', 'c']);
    });

    it('refuses any order without a list', async () => {
      const { shortcuts, api } = setup();

      await expect(shortcuts.reorder([])).resolves.toBe(false);

      expect(api.reorderShortcuts).not.toHaveBeenCalled();
    });

    it('says why it cannot reorder now, and the retry sends the order', async () => {
      const { shortcuts, host, flags, api } = withList();
      api.reorderShortcuts.mockResolvedValue(confirmedList(['c', 'b', 'a']));
      flags.editable = false;

      await expect(shortcuts.reorder(['c', 'b', 'a'])).resolves.toBe(false);
      flags.editable = true;
      host.blocked.mock.calls[0][0]();

      await vi.waitFor(() =>
        expect(api.reorderShortcuts).toHaveBeenCalledExactlyOnceWith(['c', 'b', 'a']),
      );
    });

    it('sends only the newest of the orders tapped during a send, and settles on the confirmed one', async () => {
      const { shortcuts, api, slowDone } = withList();
      const first = deferred<TvShortcut[]>();
      api.reorderShortcuts.mockReturnValueOnce(first.promise);
      api.reorderShortcuts.mockResolvedValueOnce(confirmedList(['c', 'b', 'a']));

      const run = shortcuts.reorder(['b', 'a', 'c']);
      const second = shortcuts.reorder(['b', 'c', 'a']);
      const third = shortcuts.reorder(['c', 'b', 'a']);
      expect(ids(shortcuts.list())).toEqual(['c', 'b', 'a']);
      first.resolve(confirmedList(['b', 'a', 'c']));

      await expect(Promise.all([run, second, third])).resolves.toEqual([true, true, true]);
      expect(api.reorderShortcuts.mock.calls).toEqual([[['b', 'a', 'c']], [['c', 'b', 'a']]]);
      expect(ids(shortcuts.list())).toEqual(['c', 'b', 'a']);
      expect(api.shortcuts).not.toHaveBeenCalled();
      expect(slowDone).toHaveBeenCalledOnce();
    });

    it.each([
      ['differs', { customLabel: 'Other' }, 1],
      ['says the same', {}, 0],
    ] as const)(
      'reads again after sending only if the held list %s',
      async (_case, change, reads) => {
        const { shortcuts, api } = withList();
        const answer = deferred<TvShortcut[]>();
        api.reorderShortcuts.mockReturnValue(answer.promise);
        const confirmed = confirmedList(['b', 'a', 'c']);
        api.shortcuts.mockResolvedValue(confirmed);

        const run = shortcuts.reorder(['b', 'a', 'c']);
        shortcuts.receive([{ ...confirmed[0], ...change }, confirmed[1], confirmed[2]]);
        answer.resolve(confirmed);
        await run;

        expect(api.shortcuts).toHaveBeenCalledTimes(reads);
        expect(shortcuts.list()).toEqual(confirmed);
      },
    );

    it('reads again when the held list has another size', async () => {
      const { shortcuts, api } = withList();
      const answer = deferred<TvShortcut[]>();
      api.reorderShortcuts.mockReturnValue(answer.promise);

      const run = shortcuts.reorder(['b', 'a', 'c']);
      shortcuts.receive([]);
      answer.resolve(confirmedList(['b', 'a', 'c']));
      await run;

      expect(api.shortcuts).toHaveBeenCalledOnce();
    });

    it('goes back to the last confirmed order when a later send is refused', async () => {
      const { shortcuts, host, api } = withList();
      const first = deferred<TvShortcut[]>();
      const error = new Error('refused');
      api.reorderShortcuts.mockReturnValueOnce(first.promise).mockRejectedValueOnce(error);
      api.shortcuts.mockRejectedValue(new Error('offline'));

      const run = shortcuts.reorder(['b', 'a', 'c']);
      void shortcuts.reorder(['c', 'b', 'a']);
      first.resolve(confirmedList(['b', 'a', 'c']));

      await expect(run).resolves.toBe(false);
      expect(ids(shortcuts.list())).toEqual(['b', 'a', 'c']);
      expect(host.reorderFailed).toHaveBeenCalledExactlyOnceWith(error, ['c', 'b', 'a']);
      expect(api.shortcuts).toHaveBeenCalledOnce();
    });

    it('does not read again after a refusal when editing is no longer possible', async () => {
      const { shortcuts, flags, api } = withList();
      api.reorderShortcuts.mockImplementation(async () => {
        flags.editable = false;
        throw new Error('offline');
      });

      await expect(shortcuts.reorder(['b', 'a', 'c'])).resolves.toBe(false);

      expect(ids(shortcuts.list())).toEqual(['a', 'b', 'c']);
      expect(api.shortcuts).not.toHaveBeenCalled();
    });

    it('drops the list read after a refusal when the TV changed meanwhile', async () => {
      const { shortcuts, flags, api } = withList();
      api.reorderShortcuts.mockRejectedValue(new Error('refused'));
      api.shortcuts.mockImplementation(async () => {
        flags.epoch++;
        return confirmedList(['c', 'b', 'a']);
      });

      await expect(shortcuts.reorder(['b', 'a', 'c'])).resolves.toBe(false);
      await vi.waitFor(() => expect(api.shortcuts).toHaveBeenCalledOnce());

      expect(ids(shortcuts.list())).toEqual(['a', 'b', 'c']);
    });

    it.each(['accepted', 'refused'])(
      'ignores an order %s after the TV changed and lets the new TV reorder',
      async (outcome) => {
        const { shortcuts, host, flags, api } = withList();
        const old = deferred<TvShortcut[]>();
        api.reorderShortcuts.mockReturnValueOnce(old.promise);
        const run = shortcuts.reorder(['b', 'a', 'c']);

        flags.epoch++;
        shortcuts.forget();
        if (outcome === 'accepted') old.resolve(confirmedList(['b', 'a', 'c']));
        else old.reject(new Error('late'));

        await expect(run).resolves.toBe(false);
        expect(shortcuts.list()).toBeNull();
        expect(host.reorderFailed).not.toHaveBeenCalled();

        shortcuts.receive(start);
        api.reorderShortcuts.mockResolvedValueOnce(confirmedList(['c', 'b', 'a']));
        await expect(shortcuts.reorder(['c', 'b', 'a'])).resolves.toBe(true);
      },
    );
  });
});
