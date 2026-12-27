import {
  applyChanges,
  budgetState,
  closedPurchases,
  emptySnapshot,
  findProduct,
  lastPrices,
  listSections,
  marketRows,
  neededCount,
  pickedSavings,
  purchaseLines,
  openPurchase,
  parseMoney,
  pickedTotal,
  project,
  suggestProducts,
  type Change,
  type PendingOperation,
  type Snapshot,
} from './shopping-model';
import { adoptPurchase, alignLines, classifyResult } from './shopping-reconcile';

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

describe('applyChanges', () => {
  it('keeps the last change of each record and ignores what the screen does not show', () => {
    const snapshot = applyChanges(house(), [
      change('product', 'milk', { name: 'Leite integral', section: 'Frios', deleted: false }),
      change('member', 'someone', { userId: 'someone', deleted: false }),
      change('product', 'broken', null as unknown as object),
    ]);

    expect(snapshot.products.get('milk')?.name).toBe('Leite integral');
    expect(snapshot.products.size).toBe(3);
  });

  it('does not change the snapshot it received', () => {
    const before = house();
    applyChanges(before, [
      change('product', 'milk', { name: 'Outro', section: '', deleted: false }),
    ]);

    expect(before.products.get('milk')?.name).toBe('Leite');
  });

  it('hides a tombstone from the list', () => {
    const snapshot = applyChanges(house(), [
      change('listItem', 'li-milk', {
        productId: 'milk',
        quantity: 2,
        needed: true,
        deleted: true,
      }),
    ]);

    expect(
      listSections(snapshot)
        .flatMap((s) => s.rows)
        .map((r) => r.product.name),
    ).toEqual(['Pão']);
  });
});

describe('listSections', () => {
  it('shows only what is needed, by category in the order of the aisles', () => {
    // "Frios" não é categoria conhecida: vale a do nome (Leite → laticínios); o pão sem seção vai para a padaria.
    expect(
      listSections(house()).map((s) => [s.category, s.rows.map((r) => r.product.name)]),
    ).toEqual([
      ['padaria', ['Pão']],
      ['laticinios', ['Leite']],
    ]);
  });

  it('follows the category chosen by the person over the one of the name', () => {
    const snapshot = project(house(), [
      operation('product', 'milk', { name: 'Leite', section: 'bebidas' }),
    ]);
    expect(listSections(snapshot).map((s) => s.category)).toEqual(['padaria', 'bebidas']);
    expect(neededCount(snapshot)).toBe(2);
  });
});

describe('project (pending writes over the server snapshot)', () => {
  it('shows a product and its list item before the server knows them', () => {
    const snapshot = project(house(), [
      operation('product', 'eggs', { name: 'Ovos' }),
      operation('listItem', 'li-eggs', { productId: 'eggs', quantity: 1, needed: true }),
    ]);

    expect(
      listSections(snapshot)
        .flatMap((s) => s.rows)
        .map((r) => r.product.name),
    ).toEqual(['Pão', 'Leite', 'Ovos']);
  });

  it('applies the writes in the order they were made: the last touch wins', () => {
    const body = { productId: 'milk', quantity: 2 };
    const snapshot = project(house(), [
      operation('listItem', 'li-milk', { ...body, needed: false }),
      operation('listItem', 'li-milk', { ...body, needed: true }),
      operation('listItem', 'li-milk', { ...body, needed: false }),
    ]);

    expect(snapshot.listItems.get('li-milk')?.needed).toBe(false);
  });

  it('closing a purchase clears from the list what was picked, and only that', () => {
    const open = applyChanges(house(), [
      change('purchase', 'p1', { status: 'open', budget: null, deleted: false }),
      change('purchaseItem', 'l-milk', {
        purchaseId: 'p1',
        productId: 'milk',
        quantity: 2,
        unitPrice: 5,
        picked: true,
        deleted: false,
      }),
      change('purchaseItem', 'l-bread', {
        purchaseId: 'p1',
        productId: 'bread',
        quantity: 1,
        picked: false,
        deleted: false,
      }),
    ]);

    const closed = project(open, [operation('closePurchase', 'p1', { totalPaid: 10 })]);

    expect(openPurchase(closed)).toBeUndefined();
    expect(closedPurchases(closed).map((p) => [p.id, p.totalPaid])).toEqual([['p1', 10]]);
    expect(closed.listItems.get('li-milk')?.needed).toBe(false);
    expect(closed.listItems.get('li-bread')?.needed).toBe(true);
  });

  it('a budget for a purchase that is not there changes nothing', () => {
    const before = house();

    expect(project(before, [operation('budget', 'gone', { budget: 10 })])).toBe(before);
  });
});

describe('marketRows, total and budget', () => {
  function market(): Snapshot {
    return applyChanges(house(), [
      change('purchase', 'p1', { status: 'open', budget: 20, deleted: false }),
      change('purchaseItem', 'l-milk', {
        purchaseId: 'p1',
        productId: 'milk',
        quantity: 2,
        unitPrice: 5.1,
        picked: true,
        deleted: false,
      }),
      change('purchaseItem', 'l-other', {
        purchaseId: 'p2',
        productId: 'rice',
        quantity: 1,
        unitPrice: 99,
        picked: true,
        deleted: false,
      }),
    ]);
  }

  it('lists the lines of the purchase and what is on the list without a line, unpicked first', () => {
    const snapshot = market();
    const rows = marketRows(snapshot, openPurchase(snapshot)!);

    expect(rows.map((r) => [r.product.name, r.lineId, r.picked])).toEqual([
      ['Pão', null, false],
      ['Leite', 'l-milk', true],
    ]);
  });

  it('sums only what was picked and has a price, in cents', () => {
    const snapshot = project(market(), [
      operation(
        'purchaseItem',
        'l-bread',
        { productId: 'bread', quantity: 3, unitPrice: 0.1, picked: true },
        'p1',
      ),
      operation(
        'purchaseItem',
        'l-rice',
        { productId: 'rice', quantity: 1, unitPrice: 7, picked: false },
        'p1',
      ),
    ]);

    // 2 × 5,10 + 3 × 0,10: em ponto flutuante daria 10,500000000000002.
    expect(pickedTotal(marketRows(snapshot, openPurchase(snapshot)!))).toBe(10.5);
  });

  it('keeps the priced amount in the budget when another picked row has no price', () => {
    const snapshot = project(market(), [
      operation(
        'purchaseItem',
        'l-bread',
        { productId: 'bread', quantity: 3, unitPrice: null, picked: true },
        'p1',
      ),
    ]);
    const purchase = openPurchase(snapshot)!;
    const rows = marketRows(snapshot, purchase);
    const total = pickedTotal(rows);

    expect(rows.map((r) => [r.product.name, r.unitPrice, r.picked])).toEqual([
      ['Pão', null, true],
      ['Leite', 5.1, true],
    ]);
    expect(total).toBe(10.2);
    expect(budgetState(total, purchase.budget)).toEqual({ left: 9.8, over: 0 });
  });

  it('says how much is left or how much went over the budget', () => {
    expect(budgetState(10.5, 20)).toEqual({ left: 9.5, over: 0 });
    expect(budgetState(20, 20)).toEqual({ left: 0, over: 0 });
    expect(budgetState(20.3, 20.1)).toEqual({ left: 0, over: 0.2 });
    expect(budgetState(10, null)).toBeNull();
    expect(budgetState(10, undefined)).toBeNull();
  });
});

describe('product names', () => {
  it('finds a product the way the server compares names: no accent, no case, single spaces', () => {
    expect(findProduct(house(), '  PAO ')?.id).toBe('bread');
    expect(findProduct(house(), 'leite   ')?.id).toBe('milk');
    expect(findProduct(house(), 'Leite desnatado')).toBeUndefined();
    expect(findProduct(house(), '   ')).toBeUndefined();
  });

  it('suggests the products of the group that contain the text, never the exact one already typed', () => {
    expect(suggestProducts(house(), 'e').map((p) => p.name)).toEqual(['Leite']);
    expect(suggestProducts(house(), 'ARR').map((p) => p.name)).toEqual(['Arroz']);
    expect(suggestProducts(house(), 'arroz')).toEqual([]);
    expect(suggestProducts(house(), '')).toEqual([]);
  });
});

describe('parseMoney', () => {
  it.each([
    ['12,5', 12.5],
    ['12.50', 12.5],
    [' 7 ', 7],
    ['0', 0],
  ])('reads %s as %d', (text, value) => {
    expect(parseMoney(text)).toBe(value);
  });

  it('an empty field is "no value", not zero', () => {
    expect(parseMoney('')).toBeUndefined();
    expect(parseMoney('   ')).toBeUndefined();
  });

  it.each(['abc', '-1', '1,234', '1.2.3', '10000000', '1e3'])('refuses %s', (text) => {
    expect(parseMoney(text)).toBeNull();
  });
});

describe('classifyResult', () => {
  it.each([200, 201, 204])('%d leaves the queue as applied', (status) => {
    expect(classifyResult(status)).toBe('applied');
  });

  it.each([400, 404, 409, 410, 422])(
    '%d leaves the queue as refused: the server decided',
    (status) => {
      expect(classifyResult(status)).toBe('refused');
    },
  );

  it.each([0, 401, 403, 408, 429, 500, 502, 503])(
    '%d stays in the queue for the next attempt',
    (status) => {
      expect(classifyResult(status)).toBe('retry');
    },
  );
});

describe('a purchase opened on the device, settled with the server', () => {
  const line = { productId: 'milk', quantity: 1, unitPrice: null, picked: true };

  it('does not show a second open purchase when the group already has one', () => {
    const server = applyChanges(house(), [
      change('purchase', 'theirs', { status: 'open', deleted: false }),
    ]);
    const snapshot = project(server, [operation('openPurchase', 'mine', {})]);

    expect([...snapshot.purchases.keys()]).toEqual(['theirs']);
  });

  it('moves the items and the ceiling to the purchase of the server, and leaves the closing out', () => {
    const item = operation('purchaseItem', 'local-milk', line, 'mine');
    const budget = operation('budget', 'mine', { budget: 50 });
    const close = operation('closePurchase', 'mine', { totalPaid: 10 });
    const other = operation('listItem', 'li-milk', { productId: 'milk', needed: false });

    const { changed, dropped } = adoptPurchase([item, budget, close, other], 'mine', 'theirs');

    expect(changed).toEqual([
      { ...item, purchaseId: 'theirs' },
      { ...budget, entityId: 'theirs' },
    ]);
    expect(dropped).toEqual([close]);
  });

  it('puts a line made here on the line the server has for the same product', () => {
    const server = applyChanges(house(), [
      change('purchase', 'p1', { status: 'open', deleted: false }),
      change('purchaseItem', 'server-milk', { ...line, purchaseId: 'p1', picked: false }),
    ]);
    const mine = operation('purchaseItem', 'local-milk', line, 'p1');
    const known = operation('purchaseItem', 'server-milk', line, 'p1');

    expect(alignLines(server, [mine, known])).toEqual([{ ...mine, entityId: 'server-milk' }]);
  });

  it('keeps one line per product when the server has none, and waits while the purchase is not there', () => {
    const server = applyChanges(house(), [
      change('purchase', 'p1', { status: 'open', deleted: false }),
    ]);
    const first = operation('purchaseItem', 'a', { ...line, productId: 'rice' }, 'p1');
    const second = operation('purchaseItem', 'b', { ...line, productId: 'rice' }, 'p1');
    const waiting = operation('purchaseItem', 'c', line, 'not-yet');

    expect(alignLines(server, [first, second, waiting])).toEqual([{ ...second, entityId: 'a' }]);
  });
});

describe('a purchase from scratch and the promotion', () => {
  it('a purchase opened from scratch leaves the list out of the market', () => {
    const snapshot = project(house(), [operation('openPurchase', 'p1', { fromList: false })]);
    const purchase = openPurchase(snapshot)!;

    expect(purchase.fromList).toBe(false);
    expect(marketRows(snapshot, purchase)).toEqual([]);
  });

  it('an opening without the choice (older devices) uses the list, as before', () => {
    const snapshot = project(house(), [operation('openPurchase', 'p1', {})]);
    const purchase = openPurchase(snapshot)!;

    expect(purchase.fromList).toBe(true);
    expect(marketRows(snapshot, purchase).map((r) => r.product.name)).toEqual(['Pão', 'Leite']);
  });

  it('the promotion travels with the price: a pick keeps it, clearing the price clears it', () => {
    const open = project(house(), [operation('openPurchase', 'p1', { fromList: false })]);
    const line = { productId: 'milk', quantity: 3 };
    const priced = project(open, [
      operation(
        'purchaseItem',
        'l1',
        {
          ...line,
          unitPrice: 3.33,
          regularPrice: 4.99,
          promoNote: ' leve 3 pague 2 ',
          picked: true,
        },
        'p1',
      ),
    ]);
    expect(priced.purchaseItems.get('l1')).toMatchObject({
      unitPrice: 3.33,
      regularPrice: 4.99,
      promoNote: 'leve 3 pague 2',
    });

    const picked = project(priced, [
      operation('purchaseItem', 'l1', { ...line, picked: false, only: 'picked' }, 'p1'),
    ]);
    expect(picked.purchaseItems.get('l1')?.promoNote).toBe('leve 3 pague 2');

    const cleared = project(picked, [
      operation(
        'purchaseItem',
        'l1',
        { ...line, unitPrice: null, regularPrice: 4.99, picked: false, only: 'price' },
        'p1',
      ),
    ]);
    expect(cleared.purchaseItems.get('l1')).toMatchObject({
      unitPrice: null,
      regularPrice: null,
      promoNote: null,
    });
  });

  it('sums what the promotion saved on what was picked, and lists the lines of a past purchase', () => {
    const snapshot = project(house(), [
      operation('openPurchase', 'p1', { fromList: false }),
      operation(
        'purchaseItem',
        'l1',
        { productId: 'milk', quantity: 3, unitPrice: 3.33, regularPrice: 4.99, picked: true },
        'p1',
      ),
      operation(
        'purchaseItem',
        'l2',
        { productId: 'bread', quantity: 1, unitPrice: 1, regularPrice: 2, picked: false },
        'p1',
      ),
    ]);
    const purchase = openPurchase(snapshot)!;

    expect(pickedSavings(marketRows(snapshot, purchase))).toBe(4.98);
    expect(purchaseLines(snapshot, 'p1').map((r) => [r.product.name, r.picked])).toEqual([
      ['Leite', true],
      ['Pão', false],
    ]);
  });
});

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
