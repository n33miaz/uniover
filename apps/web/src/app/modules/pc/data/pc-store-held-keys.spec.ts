import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcApi } from './pc-api';
import { CANCELLED, type PcFailure, pcFailureOf } from './pc-failure';
import {
  AccountChanged,
  PcStoreHeldKeys,
  type PcStoreHeldKeysHost,
  UP_RETRY_BACKOFF_MS,
  pause,
} from './pc-store-held-keys';

const BLOCKED: PcFailure = { kind: 'offline', message: 'blocked' };
const httpError = (status: number) => new HttpErrorResponse({ status });
const flush = () => vi.advanceTimersByTimeAsync(0);

function setup() {
  const scope = signal('a');
  const api = {
    key: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
    keyRelease: vi.fn<(...args: unknown[]) => Promise<void>>(() => Promise.resolve()),
  };
  const releaseLeft = vi.fn<() => void>();
  const attempt = async (call: () => Promise<void>): Promise<PcFailure | null> => {
    try {
      await call();
      return null;
    } catch (error) {
      return pcFailureOf(error);
    }
  };
  const host = {
    canSend: vi.fn(() => true),
    blocked: () => BLOCKED,
    account: () => scope(),
    syncAccount: vi.fn<() => void>(),
    assertAccount: vi.fn((owner: string | null) => {
      if (owner !== scope()) throw new AccountChanged();
    }),
    attended: vi.fn(() => true),
    run: vi.fn(attempt),
    queueInput: vi.fn(attempt),
    drainInput: vi.fn((): Promise<unknown> => Promise.resolve()),
    lateRelease: vi.fn<PcStoreHeldKeysHost['lateRelease']>(() => releaseLeft),
    changed: vi.fn<() => void>(),
  } satisfies PcStoreHeldKeysHost;
  TestBed.configureTestingModule({
    providers: [
      { provide: PcApi, useValue: api },
      { provide: PcChoice, useValue: { scope } },
    ],
  });
  const keys = TestBed.runInInjectionContext(() => new PcStoreHeldKeys(host));
  return { keys, host, api, scope, releaseLeft };
}

describe('PcStoreHeldKeys', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  describe('pause', () => {
    it('resolves only after the given time', async () => {
      const done = vi.fn();
      void pause(50).then(done);

      await vi.advanceTimersByTimeAsync(49);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toHaveBeenCalledOnce();
    });
  });

  describe('hold', () => {
    it('sends a DOWN, lists the key and tells the host', async () => {
      const { keys, host, api, releaseLeft } = setup();

      expect(await keys.hold('ALT')).toBeNull();
      await flush();

      expect(host.syncAccount).toHaveBeenCalledOnce();
      expect(api.key).toHaveBeenCalledExactlyOnceWith('ALT', [], { action: 'DOWN' });
      expect(keys.held()).toEqual(['ALT']);
      expect(host.changed).toHaveBeenCalledOnce();
      expect(releaseLeft).toHaveBeenCalledOnce();
      expect(api.keyRelease).not.toHaveBeenCalled();
    });

    it('gives the host a late release addressed to the PC that was left', async () => {
      const { keys, host, api } = setup();
      await keys.hold('WIN');

      await host.lateRelease.mock.calls[0]?.[0]('old-pc');

      expect(api.keyRelease).toHaveBeenCalledExactlyOnceWith('WIN', { pc: 'old-pc' });
    });

    it('answers why nothing can be sent, and holds nothing', async () => {
      const { keys, host, api } = setup();
      host.canSend.mockReturnValue(false);

      expect(await keys.hold('ALT')).toBe(BLOCKED);
      expect(keys.held()).toEqual([]);
      expect(api.key).not.toHaveBeenCalled();
    });

    it('does nothing for a key that is already held', async () => {
      const { keys, host, api } = setup();
      await keys.hold('ALT');

      expect(await keys.hold('ALT')).toBeNull();
      expect(api.key).toHaveBeenCalledOnce();
      expect(host.changed).toHaveBeenCalledOnce();
    });

    it('is cancelled when nobody is attending', async () => {
      const { keys, host, api } = setup();
      host.attended.mockReturnValue(false);

      expect(await keys.hold('ALT')).toBe(CANCELLED);
      expect(keys.held()).toEqual([]);
      expect(api.key).not.toHaveBeenCalled();
    });

    it('does not send a DOWN whose account changed while it waited in the queue', async () => {
      const { keys, host, api, scope } = setup();
      host.queueInput.mockImplementationOnce(async (call) => {
        scope.set('b');
        await call();
        return null;
      });

      expect(await keys.hold('ALT')).toBe(CANCELLED);
      expect(api.key).not.toHaveBeenCalled();
    });

    it('unlists the key when the queue cancelled the request', async () => {
      const { keys, host, api } = setup();
      host.queueInput.mockResolvedValueOnce(CANCELLED);

      expect(await keys.hold('ALT')).toBe(CANCELLED);
      await flush();

      expect(keys.held()).toEqual([]);
      expect(api.keyRelease).not.toHaveBeenCalled();
    });

    it('releases persistently when the DOWN fails, returning the DOWN failure', async () => {
      const { keys, api } = setup();
      api.key.mockRejectedValueOnce(httpError(502));
      api.keyRelease.mockRejectedValue(httpError(503));

      expect((await keys.hold('ALT'))?.kind).toBe('failed');
      await vi.advanceTimersByTimeAsync(5_000);

      expect(api.keyRelease.mock.calls.length).toBeGreaterThan(1);
      expect(keys.held()).toEqual([]);
    });

    it('leaves the state alone when the DOWN fails after the account changed', async () => {
      const { keys, api, scope } = setup();
      api.key.mockImplementationOnce(() => {
        scope.set('b');
        return Promise.reject(httpError(502));
      });

      expect((await keys.hold('ALT'))?.kind).toBe('failed');
      await flush();

      expect(keys.held()).toEqual(['ALT']);
      expect(api.keyRelease).not.toHaveBeenCalled();
    });
  });

  describe('release', () => {
    it('waits for the input queue before the UP', async () => {
      const { keys, host, api } = setup();
      let drained!: () => void;
      host.drainInput.mockReturnValueOnce(new Promise<void>((resolve) => (drained = resolve)));

      const releasing = keys.release('ALT');
      await flush();
      expect(api.keyRelease).not.toHaveBeenCalled();
      drained();

      expect(await releasing).toBeNull();
      expect(api.keyRelease).toHaveBeenCalledExactlyOnceWith('ALT');
      expect(host.changed).not.toHaveBeenCalled();
    });

    it('is cancelled when the account changes while the queue drains', async () => {
      const { keys, host, api, scope } = setup();
      await keys.hold('ALT');
      host.drainInput.mockImplementationOnce(() => Promise.resolve(scope.set('b')));

      expect(await keys.release('ALT')).toBe(CANCELLED);
      expect(api.keyRelease).not.toHaveBeenCalled();
      expect(keys.held()).toEqual(['ALT']);
    });

    it('keeps the key listed when a plain release fails', async () => {
      const { keys, api } = setup();
      await keys.hold('ALT');
      api.keyRelease.mockRejectedValueOnce(httpError(503));

      expect((await keys.release('ALT'))?.kind).toBe('offline');
      expect(keys.held()).toEqual(['ALT']);
      expect(api.keyRelease).toHaveBeenCalledOnce();
    });

    it('tries after each backoff, then gives up on the state and returns the last failure', async () => {
      const { keys, api } = setup();
      await keys.hold('ALT');
      api.keyRelease
        .mockRejectedValueOnce(httpError(502))
        .mockRejectedValueOnce(httpError(502))
        .mockRejectedValueOnce(httpError(503));

      const releasing = keys.release('ALT', { persistent: true });
      await flush();
      expect(api.keyRelease).toHaveBeenCalledTimes(1);
      for (const [index, wait] of UP_RETRY_BACKOFF_MS.entries()) {
        await vi.advanceTimersByTimeAsync(wait - 1);
        expect(api.keyRelease).toHaveBeenCalledTimes(index + 1);
        await vi.advanceTimersByTimeAsync(1);
        expect(api.keyRelease).toHaveBeenCalledTimes(index + 2);
      }

      expect((await releasing)?.kind).toBe('offline');
      expect(keys.held()).toEqual([]);
    });

    it('stops retrying when the account changes during a wait', async () => {
      const { keys, api, scope } = setup();
      await keys.hold('ALT');
      api.keyRelease.mockRejectedValueOnce(httpError(502));

      const releasing = keys.release('ALT', { persistent: true });
      await flush();
      scope.set('b');
      await vi.advanceTimersByTimeAsync(5_000);

      expect((await releasing)?.kind).toBe('failed');
      expect(api.keyRelease).toHaveBeenCalledOnce();
      expect(keys.held()).toEqual(['ALT']);
    });

    it('is cancelled, without retrying, when the host says the account changed', async () => {
      const { keys, host, api } = setup();
      host.assertAccount.mockImplementationOnce(() => {
        throw new AccountChanged();
      });

      expect(await keys.release('ALT', { persistent: true })).toBe(CANCELLED);
      expect(api.keyRelease).not.toHaveBeenCalled();
    });

    it('sends again the UP of a key released before its DOWN ended', async () => {
      const { keys, api } = setup();
      let finish!: () => void;
      api.key.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
      const holding = keys.hold('ALT');
      await keys.release('ALT');
      expect(api.keyRelease).toHaveBeenCalledOnce();

      finish();
      await holding;
      await flush();

      expect(api.keyRelease).toHaveBeenCalledTimes(2);
    });

    it('sends no extra UP when the DOWN ends under another account', async () => {
      const { keys, api, scope } = setup();
      let finish!: () => void;
      api.key.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
      const holding = keys.hold('ALT');
      scope.set('b');
      keys.discard();

      finish();
      await holding;
      await flush();

      expect(api.keyRelease).not.toHaveBeenCalled();
    });
  });

  describe('releaseAll', () => {
    it('releases every held key', async () => {
      const { keys, api } = setup();
      await keys.hold('CTRL');
      await keys.hold('SHIFT');

      await keys.releaseAll();

      expect(api.keyRelease.mock.calls).toEqual([['CTRL'], ['SHIFT']]);
      expect(keys.held()).toEqual([]);
    });

    it('passes persistence on, so a failed UP is tried again', async () => {
      const { keys, api } = setup();
      await keys.hold('CTRL');
      api.keyRelease.mockRejectedValueOnce(httpError(502));

      const releasing = keys.releaseAll({ persistent: true });
      await vi.advanceTimersByTimeAsync(5_000);
      await releasing;

      expect(api.keyRelease).toHaveBeenCalledTimes(2);
      expect(keys.held()).toEqual([]);
    });

    it('sends nothing when nothing is held', async () => {
      const { keys, api } = setup();

      await keys.releaseAll();

      expect(api.keyRelease).not.toHaveBeenCalled();
    });
  });

  describe('releaseOnHide', () => {
    it('sends a keepalive UP at once and unlists only those that got through', async () => {
      const { keys, host, api } = setup();
      await keys.hold('CTRL');
      await keys.hold('SHIFT');
      api.keyRelease.mockRejectedValueOnce(httpError(503));

      keys.releaseOnHide();
      expect(api.keyRelease.mock.calls).toEqual([
        ['CTRL', { keepalive: true }],
        ['SHIFT', { keepalive: true }],
      ]);
      await flush();

      expect(keys.held()).toEqual(['CTRL']);
      expect(host.drainInput).not.toHaveBeenCalled();
    });

    it('sends nothing when nothing is held', () => {
      const { keys, api } = setup();

      keys.releaseOnHide();

      expect(api.keyRelease).not.toHaveBeenCalled();
    });
  });

  describe('drop and discard', () => {
    it('drop forgets the keys once, sending nothing', async () => {
      const { keys, host, api } = setup();
      await keys.hold('ALT');
      host.changed.mockClear();

      keys.drop();
      keys.drop();

      expect(keys.held()).toEqual([]);
      expect(host.changed).toHaveBeenCalledOnce();
      expect(api.keyRelease).not.toHaveBeenCalled();
    });

    it('discard spares the new account only the next release', async () => {
      const { keys, api } = setup();
      await keys.hold('ALT');
      keys.discard();

      expect(await keys.release('ALT')).toBeNull();
      expect(api.keyRelease).not.toHaveBeenCalled();
      await keys.release('ALT');
      expect(api.keyRelease).toHaveBeenCalledOnce();
    });

    it('discard with nothing held does not spare the next release', async () => {
      const { keys, api } = setup();

      keys.discard();
      await keys.release('ALT');

      expect(api.keyRelease).toHaveBeenCalledOnce();
    });

    it('a new hold clears what discard marked', async () => {
      const { keys, api } = setup();
      await keys.hold('ALT');
      keys.discard();

      await keys.hold('ALT');
      await keys.release('ALT');

      expect(api.keyRelease).toHaveBeenCalledExactlyOnceWith('ALT');
    });
  });
});
