import { TestBed } from '@angular/core/testing';
import { OFFLINE_DB, OfflineDb, OutboxItem } from './offline-db';
import { OutboxStore, QueueStorageFullError } from './outbox-store';
import { QUEUE_RUNTIME } from './queue-ports';
import { createTestDb, FakeRuntime, NEW_ITEM } from './queue-test-kit';

function row(id: string, overrides: Partial<OutboxItem> = {}): OutboxItem {
  return {
    id,
    method: 'POST',
    url: '/api/v1/test/items',
    body: { id },
    module: 'teste',
    createdAt: 1,
    attempts: 0,
    nextAttemptAt: 0,
    status: 'pending',
    lastError: null,
    revision: 0,
    ...overrides,
  };
}

describe('OutboxStore', () => {
  let db: OfflineDb;
  let runtime: FakeRuntime;
  let store: OutboxStore;

  beforeEach(() => {
    db = createTestDb();
    runtime = new FakeRuntime();
    TestBed.configureTestingModule({
      providers: [
        OutboxStore,
        { provide: OFFLINE_DB, useValue: db },
        { provide: QUEUE_RUNTIME, useValue: runtime },
      ],
    });
    store = TestBed.inject(OutboxStore);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  const counts = () => [store.pendingCount(), store.failedCount()];

  it('starts with empty counters and no last sync', () => {
    expect(counts()).toEqual([0, 0]);
    expect(store.lastSyncAt()).toBeNull();
  });

  describe('add', () => {
    it('persists a fresh pending item and counts it', async () => {
      const item = await store.add(NEW_ITEM);

      expect(item).toEqual({
        ...NEW_ITEM,
        id: expect.any(String),
        createdAt: runtime.time,
        attempts: 0,
        nextAttemptAt: 0,
        status: 'pending',
        lastError: null,
        revision: 0,
      });
      expect(await store.get(item.id)).toEqual(item);
      expect(counts()).toEqual([1, 0]);
    });

    it('keeps createdAt increasing within one millisecond and when the clock goes back', async () => {
      const start = runtime.time;
      const first = await store.add(NEW_ITEM);
      const second = await store.add(NEW_ITEM);
      runtime.time = start - 60_000;
      const third = await store.add(NEW_ITEM);

      expect([first.createdAt, second.createdAt, third.createdAt]).toEqual([
        start,
        start + 1,
        start + 2,
      ]);
      expect((await store.list()).map((i) => i.id)).toEqual([first.id, second.id, third.id]);
    });

    it('turns a quota error into QueueStorageFullError, keeping the cause', async () => {
      const quota = Object.assign(new Error('full'), { name: 'QuotaExceededError' });
      vi.spyOn(db, 'transaction').mockRejectedValue(quota);

      const error = await store.add(NEW_ITEM).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(QueueStorageFullError);
      expect((error as QueueStorageFullError).cause).toBe(quota);
    });

    // Dexie can report a quota failure at commit time as an AbortError with the cause in `inner`.
    it('turns a quota error wrapped in an AbortError into QueueStorageFullError', async () => {
      const aborted = Object.assign(new Error('aborted'), {
        name: 'AbortError',
        inner: Object.assign(new Error('full'), { name: 'QuotaExceededError' }),
      });
      vi.spyOn(db, 'transaction').mockRejectedValue(aborted);

      const error = await store.add(NEW_ITEM).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(QueueStorageFullError);
      expect((error as QueueStorageFullError).cause).toBe(aborted);
    });

    it('passes through an AbortError with another cause', async () => {
      const aborted = Object.assign(new Error('aborted'), {
        name: 'AbortError',
        inner: Object.assign(new Error('duplicate'), { name: 'ConstraintError' }),
      });
      vi.spyOn(db, 'transaction').mockRejectedValue(aborted);

      await expect(store.add(NEW_ITEM)).rejects.toBe(aborted);
    });
  });

  describe('oldestPending', () => {
    it('returns undefined when nothing is waiting', async () => {
      await db.outbox.bulkAdd([row('a', { status: 'sending' }), row('b', { status: 'failed' })]);

      expect(await store.oldestPending()).toBeUndefined();
    });

    it('takes the oldest pending item, breaking ties by id', async () => {
      await db.outbox.bulkAdd([
        row('a', { createdAt: 3 }),
        row('c', { createdAt: 2 }),
        row('b', { createdAt: 2 }),
        row('d', { createdAt: 1, status: 'failed' }),
      ]);

      expect((await store.oldestPending())?.id).toBe('b');
    });
  });

  describe('markSending', () => {
    it('marks a pending item as in flight and counts the attempt', async () => {
      await db.outbox.add(row('a', { attempts: 2 }));

      const marked = await store.markSending('a', 0);

      expect(marked).toMatchObject({ status: 'sending', attempts: 3 });
      expect(await store.get('a')).toEqual(marked);
    });

    it.each([
      ['another revision', row('a', { revision: 1 })],
      ['an item already in flight', row('a', { status: 'sending' })],
      ['a failed item', row('a', { status: 'failed' })],
    ])('leaves %s untouched', async (_, existing) => {
      await db.outbox.add(existing);

      expect(await store.markSending('a', 0)).toBeUndefined();
      expect(await store.get('a')).toEqual(existing);
    });

    it('returns undefined for a missing item', async () => {
      expect(await store.markSending('missing', 0)).toBeUndefined();
    });
  });

  describe('giveBack', () => {
    it('returns the item to pending without counting the attempt', async () => {
      await db.outbox.add(row('a', { status: 'sending', attempts: 2 }));

      await store.giveBack('a', 0);

      expect(await store.get('a')).toMatchObject({ status: 'pending', attempts: 1 });
      expect(counts()).toEqual([1, 0]);
    });

    it('never drops the attempts below zero', async () => {
      await db.outbox.add(row('a', { status: 'sending', attempts: 0 }));

      await store.giveBack('a', 0);

      expect((await store.get('a'))?.attempts).toBe(0);
    });

    it.each([
      ['another revision', row('a', { status: 'sending', attempts: 1, revision: 1 })],
      ['an item not in flight', row('a', { status: 'failed', attempts: 1 })],
    ])('leaves %s untouched', async (_, existing) => {
      await db.outbox.add(existing);

      await store.giveBack('a', 0);

      expect(await store.get('a')).toEqual(existing);
    });
  });

  describe('resetSending', () => {
    it('returns items left in flight to pending and keeps the others', async () => {
      await db.outbox.bulkAdd([
        row('a', { status: 'sending', attempts: 1 }),
        row('b'),
        row('c', { status: 'failed' }),
      ]);

      await store.resetSending();

      expect((await store.list()).map((i) => [i.id, i.status, i.attempts])).toEqual([
        ['a', 'pending', 1],
        ['b', 'pending', 0],
        ['c', 'failed', 0],
      ]);
      expect(counts()).toEqual([2, 1]);
    });
  });

  describe('complete', () => {
    it('removes the item and records the sync instant', async () => {
      await db.outbox.add(row('a', { status: 'sending' }));

      expect(await store.complete('a', 0)).toBe(true);
      expect(await store.get('a')).toBeUndefined();
      expect(store.lastSyncAt()).toBe(runtime.time);
      expect(counts()).toEqual([0, 0]);
    });

    it('keeps an item that changed in flight but still records the sync', async () => {
      const changed = row('a', { revision: 1 });
      await db.outbox.add(changed);

      expect(await store.complete('a', 0)).toBe(false);
      expect(await store.get('a')).toEqual(changed);
      expect(store.lastSyncAt()).toBe(runtime.time);
    });

    it('records the sync even when the item is gone', async () => {
      expect(await store.complete('missing', 0)).toBe(false);
      expect(store.lastSyncAt()).toBe(runtime.time);
    });
  });

  describe('scheduleRetry', () => {
    it('reschedules the item with the error and the server error count', async () => {
      await db.outbox.add(row('a', { status: 'sending', attempts: 1 }));

      await store.scheduleRetry('a', 0, 500, 'HTTP 500', {
        serverErrors: 1,
        firstServerErrorAt: 100,
      });

      expect(await store.get('a')).toMatchObject({
        status: 'pending',
        attempts: 1,
        nextAttemptAt: 500,
        lastError: 'HTTP 500',
        serverErrors: 1,
        firstServerErrorAt: 100,
      });
      expect(counts()).toEqual([1, 0]);
    });

    it('keeps the server error count when none is given', async () => {
      await db.outbox.add(
        row('a', { status: 'sending', serverErrors: 2, firstServerErrorAt: 100 }),
      );

      await store.scheduleRetry('a', 0, 500, 'network');

      expect(await store.get('a')).toMatchObject({ serverErrors: 2, firstServerErrorAt: 100 });
    });

    it('leaves an item that changed in flight untouched', async () => {
      const changed = row('a', { revision: 1 });
      await db.outbox.add(changed);

      await store.scheduleRetry('a', 0, 500, 'network');

      expect(await store.get('a')).toEqual(changed);
    });
  });

  describe('markFailed', () => {
    it('keeps the item as failed with the reason', async () => {
      await db.outbox.add(row('a', { status: 'sending' }));

      await store.markFailed('a', 0, 'refused');

      expect(await store.get('a')).toMatchObject({ status: 'failed', lastError: 'refused' });
      expect(counts()).toEqual([0, 1]);
    });

    it('leaves another revision untouched', async () => {
      const changed = row('a', { revision: 1 });
      await db.outbox.add(changed);

      await store.markFailed('a', 0, 'refused');

      expect(await store.get('a')).toEqual(changed);
    });
  });

  describe('retry', () => {
    it('requeues a failed item under a new id, in the same place, with counters reset', async () => {
      await db.outbox.add(
        row('a', {
          status: 'failed',
          createdAt: 7,
          attempts: 4,
          nextAttemptAt: 900,
          lastError: 'refused',
          serverErrors: 3,
          firstServerErrorAt: 100,
          revision: 2,
        }),
      );

      const next = await store.retry('a');

      expect(next).toMatchObject({
        createdAt: 7,
        status: 'pending',
        attempts: 0,
        nextAttemptAt: 0,
        lastError: null,
        revision: 3,
        body: { id: 'a' },
      });
      expect(next?.id).not.toBe('a');
      expect(next?.serverErrors).toBeUndefined();
      expect(next?.firstServerErrorAt).toBeUndefined();
      expect(await store.list()).toEqual([next]);
      expect(counts()).toEqual([1, 0]);
    });

    it.each(['pending', 'sending'] as const)('ignores a %s item', async (status) => {
      const existing = row('a', { status });
      await db.outbox.add(existing);

      expect(await store.retry('a')).toBeUndefined();
      expect(await store.list()).toEqual([existing]);
    });

    it('returns undefined for a missing item', async () => {
      expect(await store.retry('missing')).toBeUndefined();
    });
  });

  describe('discard', () => {
    it('removes only the chosen item and reports whether it existed', async () => {
      await db.outbox.bulkAdd([row('a', { status: 'failed' }), row('b')]);

      expect(await store.discard('a')).toBe(true);
      expect(await store.discard('a')).toBe(false);
      expect((await store.list()).map((i) => i.id)).toEqual(['b']);
      expect(counts()).toEqual([1, 0]);
    });
  });

  describe('refresh', () => {
    it('picks up writes made by another tab, counting in-flight items as pending', async () => {
      await db.outbox.bulkAdd([
        row('a'),
        row('b', { status: 'sending' }),
        row('c', { status: 'failed' }),
      ]);
      await db.meta.put({ key: 'lastSyncAt', value: 123 });

      await store.refresh();

      expect(counts()).toEqual([2, 1]);
      expect(store.lastSyncAt()).toBe(123);
    });

    it('ignores a last sync value that is not a number', async () => {
      await db.meta.put({ key: 'lastSyncAt', value: 'yesterday' });

      await store.refresh();

      expect(store.lastSyncAt()).toBeNull();
    });
  });

  describe('claimPersistRequest', () => {
    it('is true only for the first caller, including concurrent ones', async () => {
      const claims = await Promise.all([store.claimPersistRequest(), store.claimPersistRequest()]);

      expect(claims).toEqual([true, false]);
      expect(await store.claimPersistRequest()).toBe(false);
    });
  });
});
