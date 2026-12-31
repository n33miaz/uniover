import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShoppingDb } from './shopping-db';
import { ShoppingDelivery, type DeliveryHost } from './shopping-delivery';
import type { PendingOperation } from './shopping-model';
import type { OperationResult } from './shopping-store-types';

const NOW = 1_700_000_000_000;
const HOUR = 3_600_000;

function operation(id: string, extra: object = {}): PendingOperation {
  return {
    id,
    kind: 'product',
    entityId: id,
    body: {},
    createdAt: NOW,
    groupId: 'group-1',
    ...extra,
  };
}

/** Counted server errors that put an operation one answer away from the limit. */
const ALMOST_WORN = { serverErrors: 7, firstServerErrorAt: NOW - HOUR };

const accept = (sending: readonly PendingOperation[]): OperationResult[] =>
  sending.map((sent) => ({ operationId: sent.id, status: 200 }));

const fail = (status: number) => () => {
  throw { status };
};

describe('ShoppingDelivery', () => {
  let db: ShoppingDb;
  let requests: string[][];
  let aside: string[];
  let pulls: number;
  let answer: (sending: readonly PendingOperation[]) => OperationResult[];
  let host: DeliveryHost;
  let delivery: ShoppingDelivery;

  beforeEach(() => {
    db = new ShoppingDb('uniover-shopping-delivery-test', {
      indexedDB: new FakeIDBFactory(),
      IDBKeyRange: FakeIDBKeyRange,
    });
    requests = [];
    aside = [];
    pulls = 0;
    answer = accept;
    host = {
      guard: () => undefined,
      nameGroup: async () => {
        await db.operations.toCollection().modify({ groupId: 'named' });
      },
      hasNewLines: () => false,
      pull: async () => {
        pulls++;
      },
      // Keeps in the queue whatever the server did not answer with success.
      settle: async (sending, results) => {
        const done = sending.filter((sent) =>
          results.some((result) => result.operationId === sent.id && result.status === 200),
        );
        await db.operations.bulkDelete(done.map((sent) => sent.seq!));
        return sending.length - done.length;
      },
      setAside: async (refused) => {
        aside.push(refused.id);
        await db.operations.delete(refused.seq!);
      },
    };
    delivery = new ShoppingDelivery(
      db,
      {
        send: async (sending) => {
          requests.push(sending.map((sent) => sent.id));
          return answer(sending);
        },
        changes: () => Promise.reject(new Error('the delivery does not read the feed')),
      },
      { now: () => NOW },
      host,
    );
  });

  afterEach(() => db.close());

  const queued = async () => (await db.operations.orderBy('seq').toArray()).map((row) => row.id);

  it('sends nothing and reports success with an empty queue', async () => {
    expect(await delivery.flush()).toBe(true);
    expect(requests).toEqual([]);
  });

  it.each([
    ['no answer', new Error('offline')],
    ['a thrown null', null],
    ['an expired login', { status: 401 }],
    ['a server that is unavailable', { status: 503 }],
    ['a gateway failure', { status: 522 }],
  ])('passes %s on, keeping the operation marked as sent and uncounted', async (_name, failure) => {
    await db.operations.add(operation('a'));
    answer = () => {
      throw failure;
    };

    await expect(delivery.flush()).rejects.toBe(failure);

    const [row] = await db.operations.toArray();
    expect(row.sent).toBe(true);
    expect(row).not.toHaveProperty('serverErrors');
    expect(aside).toEqual([]);
  });

  it('counts a 500 for the whole request on the first operation only', async () => {
    await db.operations.bulkAdd([operation('a'), operation('b')]);
    answer = fail(500);

    await expect(delivery.flush()).rejects.toEqual({ status: 500 });

    const rows = await db.operations.orderBy('seq').toArray();
    expect(rows[0]).toMatchObject({ serverErrors: 1, firstServerErrorAt: NOW });
    expect(rows[1]).not.toHaveProperty('serverErrors');
    expect(requests).toEqual([['a', 'b']]);
  });

  it('skips an operation dropped from the queue before it was marked as sent', async () => {
    await db.operations.add(operation('a'));
    host.guard = () => void db.operations.clear();

    expect(await delivery.flush()).toBe(true);
    expect(requests).toEqual([]);
  });

  it('neither marks nor sends when the session no longer owns the queue', async () => {
    await db.operations.add(operation('a'));
    host.guard = () => {
      throw new Error('another account');
    };

    await expect(delivery.flush()).rejects.toThrow('another account');

    expect(requests).toEqual([]);
    expect((await db.operations.toArray())[0]).not.toHaveProperty('sent');
  });

  it('names the group of the queued writes before sending them', async () => {
    await db.operations.add(operation('a', { groupId: undefined }));
    let group: string | undefined;
    answer = (sending) => {
      group = sending[0].groupId;
      return accept(sending);
    };

    expect(await delivery.flush()).toBe(true);
    expect(group).toBe('named');
  });

  it('reads the server lines once before sending a batch with new ones', async () => {
    await db.operations.add(operation('a'));
    host.hasNewLines = () => true;

    expect(await delivery.flush()).toBe(true);
    expect(pulls).toBe(1);
    expect(requests).toEqual([['a']]);
  });

  it('ends a batch at the opening of a purchase', async () => {
    await db.operations.bulkAdd([
      operation('a'),
      operation('open', { kind: 'openPurchase' }),
      operation('b'),
    ]);

    expect(await delivery.flush()).toBe(true);
    expect(requests).toEqual([['a', 'open'], ['b']]);
  });

  it('stops after one request when an operation is left unanswered', async () => {
    await db.operations.bulkAdd([operation('a'), operation('b')]);
    answer = (sending) => accept(sending.slice(0, 1));

    expect(await delivery.flush()).toBe(false);
    expect(requests).toEqual([['a', 'b']]);
    expect(await queued()).toEqual(['b']);
    expect(aside).toEqual([]);
  });

  it('does not send the second half of a refused batch when the first one is left for later', async () => {
    await db.operations.bulkAdd(['a', 'b', 'c', 'd'].map((id) => operation(id)));
    answer = (sending) => {
      if (sending.length === 4) throw { status: 422 };
      return [];
    };

    expect(await delivery.flush()).toBe(false);
    expect(requests).toEqual([
      ['a', 'b', 'c', 'd'],
      ['a', 'b'],
    ]);
    expect(await queued()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('sets aside an operation that reaches the server error limit and carries on', async () => {
    await db.operations.bulkAdd([operation('a', ALMOST_WORN), operation('b')]);
    answer = (sending) =>
      sending.map((sent) => ({ operationId: sent.id, status: sent.id === 'a' ? 500 : 200 }));

    expect(await delivery.flush()).toBe(true);
    expect(aside).toEqual(['a']);
    expect(await queued()).toEqual([]);
  });
});
