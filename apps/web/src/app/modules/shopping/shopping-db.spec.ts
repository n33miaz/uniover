import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { type PendingOperation } from './shopping-model';
import { ShoppingDb, type StoredEntity } from './shopping-db';

const options = { indexedDB: new FakeIDBFactory(), IDBKeyRange: FakeIDBKeyRange };

function pending(id: string): PendingOperation {
  return { id, kind: 'product', entityId: id, body: {}, createdAt: 1_700_000_000_000 };
}

const product = (name: string): StoredEntity => ({
  type: 'product',
  id: 'p1',
  payload: { id: 'p1', name, section: '', unit: null, deleted: false },
});

describe('ShoppingDb', () => {
  it('keeps each operation once, in the order it was written', async () => {
    const db = new ShoppingDb('uniover-shopping-a', options);
    await db.operations.add(pending('op-1'));
    await db.operations.add(pending('op-2'));

    const rows = await db.operations.toArray();
    expect(rows.map((row) => row.id)).toEqual(['op-1', 'op-2']);
    expect(rows.map((row) => row.seq)).toEqual([1, 2]);
    await db.close();
  });

  it('keeps one entity per type and id, and a later write replaces it', async () => {
    const db = new ShoppingDb('uniover-shopping-a', options);
    await db.entities.put(product('Leite'));
    expect(await db.entities.get(['product', 'p1'])).toEqual(product('Leite'));

    await db.entities.put(product('Leite Integral'));
    expect(await db.entities.count()).toBe(1);
    expect(await db.entities.get(['product', 'p1'])).toEqual(product('Leite Integral'));
    await db.close();
  });

  it('keeps one meta value per key, and a later write replaces it', async () => {
    const db = new ShoppingDb('uniover-shopping-a', options);
    await db.meta.put({ key: 'cursor', value: 3 });
    await db.meta.put({ key: 'others', value: '["u1","u2"]' });

    expect(await db.meta.get('cursor')).toEqual({ key: 'cursor', value: 3 });
    expect(await db.meta.get('others')).toEqual({ key: 'others', value: '["u1","u2"]' });

    await db.meta.put({ key: 'cursor', value: 7 });
    expect(await db.meta.count()).toBe(2);
    expect(await db.meta.get('cursor')).toEqual({ key: 'cursor', value: 7 });
    await db.close();
  });

  it('keeps the account data when the database is reopened with the same name', async () => {
    const db = new ShoppingDb('uniover-shopping-a', options);
    await db.meta.put({ key: 'groupId', value: 'g1' });
    await db.close();

    const reopened = new ShoppingDb('uniover-shopping-a', options);
    expect(await reopened.meta.get('groupId')).toEqual({ key: 'groupId', value: 'g1' });
    await reopened.close();

    const other = new ShoppingDb('uniover-shopping-b', options);
    expect(await other.meta.count()).toBe(0);
    await other.close();
  });
});
