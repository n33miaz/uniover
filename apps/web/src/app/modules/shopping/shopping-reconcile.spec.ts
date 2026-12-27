import { emptySnapshot, type PendingOperation } from './shopping-model';
import {
  adoptPurchase,
  alignLines,
  classifyResult,
  settleQueue,
  withIds,
} from './shopping-reconcile';

const operation = (changes: Partial<PendingOperation>): PendingOperation => ({
  id: 'op',
  kind: 'purchaseItem',
  entityId: 'line',
  purchaseId: 'mine',
  body: { productId: 'milk' },
  createdAt: 0,
  ...changes,
});

describe('shopping queue reconciliation', () => {
  it('keeps an operation in the queue only when another try can change the outcome', () => {
    expect([201, 409, 429, 503].map(classifyResult)).toEqual([
      'applied',
      'refused',
      'retry',
      'retry',
    ]);
  });

  it('keeps the local id on a delete and replaces only the product', () => {
    const ids = new Map([
      ['line', 'server-line'],
      ['milk', 'server-milk'],
    ]);
    const removal = operation({ body: { productId: 'milk', deleted: true } });

    expect(withIds(removal, ids)).toEqual({
      ...removal,
      body: { productId: 'server-milk', deleted: true },
    });
    const untouched = operation({});
    expect(withIds(untouched, new Map())).toBe(untouched);
  });

  it('drops the closing of a purchase that another one replaced', () => {
    const item = operation({ id: 'item' });
    const close = operation({ id: 'close', kind: 'closePurchase', entityId: 'mine', body: {} });

    expect(adoptPurchase([item, close], 'mine', 'theirs')).toEqual({
      changed: [{ ...item, purchaseId: 'theirs' }],
      dropped: [close],
    });
    expect(
      settleQueue([item, close], new Map([['milk', 'server-milk']]), {
        from: 'mine',
        to: 'theirs',
      }),
    ).toEqual({
      changed: [{ ...item, purchaseId: 'theirs', body: { productId: 'server-milk' } }],
      dropped: [close],
    });
  });

  it('leaves the lines of an unconfirmed purchase as they are', () => {
    expect(alignLines(emptySnapshot(), [operation({})])).toEqual([]);
  });
});
