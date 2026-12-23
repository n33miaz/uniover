import Dexie, { type DexieOptions } from 'dexie';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { DATABASE_NAME, OfflineDb, OutboxItem, offlineDbName } from './offline-db';

const NAME = 'uniover-offline-db-spec';

function item(id: string, overrides: Partial<OutboxItem> = {}): OutboxItem {
  return {
    id,
    method: 'PUT',
    url: `/api/v1/training/sessions/${id}`,
    body: { id },
    module: 'training',
    createdAt: 1,
    attempts: 0,
    nextAttemptAt: 0,
    status: 'pending',
    lastError: null,
    revision: 0,
    ...overrides,
  };
}

/** The next app version: same stores, one schema step above the current one. */
class NextOfflineDb extends OfflineDb {
  constructor(name: string, options: DexieOptions) {
    super(name, options);
    this.version(2)
      .stores({ outbox: 'id, createdAt, [status+createdAt+id], status, nextAttemptAt, module' })
      .upgrade((transaction) => transaction.table('meta').put({ key: 'upgraded', value: true }));
  }
}

describe('OfflineDb', () => {
  let factory: IDBFactory;
  const connections: Dexie[] = [];

  const options = (): DexieOptions => ({ indexedDB: factory, IDBKeyRange: FakeIDBKeyRange });

  function track<T extends Dexie>(db: T): T {
    connections.push(db);
    return db;
  }

  const current = () => track(new OfflineDb(NAME, options()));
  const next = () => track(new NextOfflineDb(NAME, options()));

  beforeEach(() => {
    factory = new FakeIDBFactory();
  });

  afterEach(() => {
    connections.splice(0).forEach((db) => db.close());
  });

  describe('opening', () => {
    it('keeps the historic name for the device database and suffixes the account one', () => {
      expect(track(new OfflineDb(undefined, options())).name).toBe(DATABASE_NAME);
      expect(offlineDbName('abc')).toBe(`${DATABASE_NAME}-abc`);
    });

    it('creates the queue and metadata stores with their keys and indexes', async () => {
      const db = await current().open();

      expect(db.verno).toBe(1);
      expect(db.tables.map((table) => table.name).sort()).toEqual(['meta', 'outbox']);
      expect(db.table('meta').schema.primKey.name).toBe('key');
      expect(db.table('outbox').schema.primKey.name).toBe('id');
      expect(
        db
          .table('outbox')
          .schema.indexes.map((index) => index.name)
          .sort(),
      ).toEqual(['[status+createdAt+id]', 'createdAt', 'nextAttemptAt', 'status']);
    });

    it('opens on first use and keeps the rows for the next launch', async () => {
      const first = current();
      await first.outbox.add(item('a'));
      await first.meta.put({ key: 'cursor', value: 7 });
      first.close();

      const second = current();

      expect(await second.outbox.toArray()).toEqual([item('a')]);
      expect((await second.meta.get('cursor'))?.value).toBe(7);
    });
  });

  describe('upgrade', () => {
    it('keeps the queued writes when a later version upgrades the schema', async () => {
      const old = current();
      await old.outbox.bulkAdd([item('a'), item('b', { status: 'failed', lastError: 'refused' })]);
      old.close();

      const upgraded = next();

      expect(await upgraded.outbox.toArray()).toEqual([
        item('a'),
        item('b', { status: 'failed', lastError: 'refused' }),
      ]);
      expect((await upgraded.meta.get('upgraded'))?.value).toBe(true);
      expect(await upgraded.outbox.where('module').equals('training').count()).toBe(2);
    });

    it('reads a database already upgraded by a newer version of the app', async () => {
      const newer = next();
      await newer.outbox.add(item('a'));
      newer.close();

      const rolledBack = current();

      expect(await rolledBack.outbox.toArray()).toEqual([item('a')]);
    });
  });

  describe('blocked storage', () => {
    it('lets go of its connection so that another tab can upgrade', async () => {
      const oldTab = await current().open();
      const blocked = vi.fn();
      const newTab = next();
      newTab.on('blocked', blocked);

      await newTab.open();

      expect(blocked).not.toHaveBeenCalled();
      expect(oldTab.isOpen()).toBe(false);
    });

    it('reports the block and finishes the upgrade once the other connection closes', async () => {
      (await current().open()).close();
      // A connection that ignores `versionchange`, as a frozen tab would.
      const holder = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = factory.open(NAME);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const newTab = next();
      const blocked = new Promise<void>((resolve) => newTab.on('blocked', () => resolve()));
      const opening = newTab.open();

      await blocked;
      expect(newTab.isOpen()).toBe(false);
      holder.close();
      await opening;

      expect(newTab.isOpen()).toBe(true);
    });
  });

  describe('unavailable storage', () => {
    it('rejects reads and writes when the browser has no IndexedDB', async () => {
      const db = track(new OfflineDb(NAME, { indexedDB: undefined, IDBKeyRange: FakeIDBKeyRange }));

      await expect(db.outbox.add(item('a'))).rejects.toMatchObject({
        name: 'DatabaseClosedError',
        inner: { name: 'MissingAPIError' },
      });
      await expect(db.meta.get('cursor')).rejects.toMatchObject({ name: 'DatabaseClosedError' });
      expect(db.isOpen()).toBe(false);
    });

    it.each(['SecurityError', 'QuotaExceededError'])(
      'surfaces a %s refusal to open and can open later',
      async (name) => {
        const refusal = vi.spyOn(factory, 'open').mockImplementation(() => {
          throw new DOMException('storage refused', name);
        });
        const db = current();

        await expect(db.open()).rejects.toMatchObject({ name });
        expect(db.isOpen()).toBe(false);

        refusal.mockRestore();
        await db.open();
        await db.outbox.add(item('a'));

        expect(await db.outbox.count()).toBe(1);
      },
    );
  });

  describe('failed transactions', () => {
    it('rolls back both stores when a write is refused', async () => {
      const db = current();
      await db.outbox.add(item('a'));

      await expect(
        db.transaction('rw', db.outbox, db.meta, async () => {
          await db.meta.put({ key: 'cursor', value: 1 });
          await db.outbox.add(item('b'));
          await db.outbox.add(item('a', { revision: 1 }));
        }),
      ).rejects.toMatchObject({ name: 'ConstraintError' });

      expect(await db.outbox.toArray()).toEqual([item('a')]);
      expect(await db.meta.count()).toBe(0);
    });

    it('rolls back when the work inside the transaction throws', async () => {
      const db = current();
      await db.outbox.add(item('a'));

      await expect(
        db.transaction('rw', db.outbox, async () => {
          await db.outbox.delete('a');
          throw new Error('interrupted');
        }),
      ).rejects.toThrow('interrupted');

      expect(await db.outbox.toArray()).toEqual([item('a')]);
    });

    it('refuses writes after the database is closed', async () => {
      const db = current();
      await db.open();
      db.close();

      await expect(db.outbox.add(item('a'))).rejects.toMatchObject({
        name: 'DatabaseClosedError',
      });
    });
  });
});
