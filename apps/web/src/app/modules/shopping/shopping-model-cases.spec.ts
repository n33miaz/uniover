import { applyChanges, emptySnapshot, lastPrices, project } from './shopping-model';
import type { Change, PendingOperation, Snapshot } from './shopping-model';

let sequence = 0;
function change(entityType: string, entityId: string, payload: object): Change {
  sequence += 1;
  return { sequence, entityType, entityId, payload };
}

function operation(
  kind: PendingOperation['kind'],
  entityId: string,
  body: Record<string, unknown>,
  purchaseId?: string,
): PendingOperation {
  sequence += 1;
  return { id: `op-${sequence}`, kind, entityId, body, createdAt: 1_700_000_000_000, purchaseId };
}

/** Leite e pão na lista (o pão sem seção), arroz conhecido mas fora da lista. */
function house(): Snapshot {
  return applyChanges(emptySnapshot(), [
    change('product', 'milk', { name: 'Leite', section: 'Frios', deleted: false }),
    change('product', 'bread', { name: 'Pão', section: '', deleted: false }),
    change('product', 'rice', { name: 'Arroz', section: 'Mercearia', deleted: false }),
    change('listItem', 'li-milk', { productId: 'milk', quantity: 2, needed: true, deleted: false }),
    change('listItem', 'li-bread', {
      productId: 'bread',
      quantity: 1,
      needed: true,
      deleted: false,
    }),
    change('listItem', 'li-rice', {
      productId: 'rice',
      quantity: 1,
      needed: false,
      deleted: false,
    }),
  ]);
}

describe('lastPrices', () => {
  const past = {
    status: 'closed',
    store: 'Mercado A',
    closedAt: '2026-11-10T12:00:00+00:00',
    deleted: false,
  };
  const paid = {
    purchaseId: 'past',
    productId: 'milk',
    quantity: 1,
    unitPrice: 5.49,
    picked: true,
    deleted: false,
    updatedAt: '2026-11-10T11:00:00+00:00',
  };

  it('gives the price, the store and the day of the last purchase of each product', () => {
    const snapshot = applyChanges(house(), [
      change('purchase', 'past', past),
      change('purchase', 'older', {
        ...past,
        store: 'Mercado B',
        closedAt: '2026-10-01T12:00:00+00:00',
      }),
      change('purchaseItem', 'l1', paid),
      change('purchaseItem', 'l2', { ...paid, purchaseId: 'older', unitPrice: 4 }),
      change('purchaseItem', 'l3', {
        ...paid,
        purchaseId: 'older',
        productId: 'bread',
        unitPrice: 0,
      }),
    ]);

    expect(lastPrices(snapshot)).toEqual(
      new Map([
        ['milk', { unitPrice: 5.49, store: 'Mercado A', paidAt: past.closedAt }],
        ['bread', { unitPrice: 0, store: 'Mercado B', paidAt: '2026-10-01T12:00:00+00:00' }],
      ]),
    );
  });

  it.each([
    ['the purchase is still open', { status: 'open' }, {}],
    ['the purchase was deleted', { deleted: true }, {}],
    ['the purchase has no closing date', { closedAt: null }, {}],
    ['the line was not picked', {}, { picked: false }],
    ['the line was deleted', {}, { deleted: true }],
    ['the line has no price', {}, { unitPrice: null }],
    ['the purchase is not on the device', {}, { purchaseId: 'gone' }],
  ])('leaves the price out when %s', (_, purchase, line) => {
    const snapshot = applyChanges(house(), [
      change('purchase', 'past', { ...past, ...purchase }),
      change('purchaseItem', 'l1', { ...paid, ...line }),
    ]);

    expect(lastPrices(snapshot).size).toBe(0);
  });

  /** O preço que vale entre duas linhas do leite, na ordem dada e na contrária. */
  function winners(
    first: { closedAt: string; line: object },
    second: { closedAt: string; line: object },
  ): readonly (number | undefined)[] {
    const changes = [
      change('purchase', 'a', { ...past, closedAt: first.closedAt }),
      change('purchase', 'b', { ...past, closedAt: second.closedAt }),
      change('purchaseItem', 'la', { ...paid, purchaseId: 'a', unitPrice: 1, ...first.line }),
      change('purchaseItem', 'lb', { ...paid, purchaseId: 'b', unitPrice: 2, ...second.line }),
    ];
    return [changes, [...changes].reverse()].map(
      (order) => lastPrices(applyChanges(house(), order)).get('milk')?.unitPrice,
    );
  }

  it('takes the later of two purchases of the same day, whatever the time zone they are written in', () => {
    expect(
      winners(
        { closedAt: '2026-11-10T09:00:00-03:00', line: {} },
        { closedAt: '2026-11-10T11:00:00.000Z', line: {} },
      ),
    ).toEqual([1, 1]);
  });

  it('closed at the same moment, takes the line changed last', () => {
    expect(
      winners(
        { closedAt: past.closedAt, line: { updatedAt: '2026-11-10T11:30:00+00:00' } },
        { closedAt: past.closedAt, line: {} },
      ),
    ).toEqual([1, 1]);
  });

  it('closed and changed at the same moment, gives the same answer in any order', () => {
    const [one, other] = winners(
      { closedAt: past.closedAt, line: {} },
      { closedAt: past.closedAt, line: {} },
    );

    expect(one).toBeDefined();
    expect(one).toBe(other);
  });

  it('counts a purchase closed here and not sent yet', () => {
    const snapshot = project(house(), [
      operation('openPurchase', 'mine', { fromList: false }),
      operation(
        'purchaseItem',
        'l1',
        { productId: 'milk', quantity: 1, unitPrice: 6, picked: true },
        'mine',
      ),
      operation('closePurchase', 'mine', { totalPaid: 6, store: 'Mercado C' }),
    ]);

    expect(lastPrices(snapshot).get('milk')).toEqual({
      unitPrice: 6,
      store: 'Mercado C',
      paidAt: new Date(1_700_000_000_000).toISOString(),
    });
  });
});
