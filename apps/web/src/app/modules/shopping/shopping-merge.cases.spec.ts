import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ShoppingActions } from './shopping-actions';
import { parseEntry } from './shopping-entry';
import { listSections, openPurchase } from './shopping-model';
import { ShoppingSession } from './shopping-session';
import type { ShoppingStore } from './shopping-store';
import { storeBench, type StoreBench } from './shopping-test-kit';

describe('ShoppingActions: a change made on a phone that is behind', () => {
  let bench: StoreBench;
  let mine: ShoppingStore;
  let other: ShoppingStore;
  let actions: ShoppingActions;

  beforeEach(async () => {
    bench = storeBench();
    mine = await bench.open('mine');
    await mine.enqueue('product', 'milk', { name: 'Leite' });
    await mine.enqueue('listItem', 'li-milk', { productId: 'milk', quantity: 2, needed: true });
    await mine.settled();
    TestBed.configureTestingModule({
      providers: [ShoppingActions, { provide: ShoppingSession, useValue: { store: signal(mine) } }],
    });
    actions = TestBed.inject(ShoppingActions);
  });

  afterEach(() => bench.close());

  async function bothInTheMarket(): Promise<void> {
    await actions.startPurchase(true);
    await mine.settled();
    other = await bench.open('other');
    await other.sync();
    await other.settled();
  }

  /** The other phone writes to the line; this one has not seen it yet. */
  async function otherWrites(body: Record<string, unknown>): Promise<void> {
    bench.clock += 1000;
    await other.enqueue(
      'purchaseItem',
      'server-line-1',
      { productId: 'milk', quantity: 2, unitPrice: null, picked: false, ...body },
      openPurchase(other.snapshot())!.id,
    );
    await other.settled();
    bench.clock += 1000;
  }

  const line = () => bench.server.rowsOf('purchaseItem')[0].payload;

  it('a quantity change keeps the price and the pick made on another phone', async () => {
    await bothInTheMarket();
    await otherWrites({ unitPrice: 5.49, regularPrice: 6.99, promoNote: 'promo', picked: true });

    await actions.setQuantity(actions.rows()[0], 3);
    await mine.settled();

    const kept = { unitPrice: 5.49, regularPrice: 6.99, promoNote: 'promo', picked: true };
    expect(line()).toMatchObject({ quantity: 3, ...kept });
    expect(actions.rows()[0]).toMatchObject({ quantity: 3, ...kept });
  });

  it('typing an item with a quantity keeps the price made on another phone', async () => {
    await bothInTheMarket();
    await otherWrites({ unitPrice: 5.49 });

    await actions.quickAdd(parseEntry('leite 3x')!);
    await mine.settled();

    expect(line()).toMatchObject({ quantity: 3, unitPrice: 5.49, picked: true });
  });

  it('typing an item with a price keeps the quantity made on another phone', async () => {
    await bothInTheMarket();
    await otherWrites({ quantity: 6 });

    await actions.quickAdd(parseEntry('leite 5,49')!);
    await mine.settled();

    expect(line()).toMatchObject({ quantity: 6, unitPrice: 5.49, picked: true });
  });

  it('a quantity change in the list does not bring back what another phone dropped', async () => {
    other = await bench.open('other');
    await other.enqueue('listItem', 'li-milk', {
      productId: 'milk',
      quantity: 2,
      needed: false,
      only: 'needed',
    });
    await other.settled();

    const [row] = listSections(mine.snapshot())[0].rows;
    await actions.setListQuantity(row, 5);
    await mine.settled();

    expect(bench.server.rowsOf('listItem')[0].payload).toMatchObject({
      quantity: 5,
      needed: false,
    });
    expect(mine.snapshot().listItems.get('li-milk')).toMatchObject({ quantity: 5, needed: false });
  });
});
