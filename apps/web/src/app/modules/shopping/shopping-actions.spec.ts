import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ShoppingActions, PROMO_NOTE } from './shopping-actions';
import { parseEntry } from './shopping-entry';
import { listSections, type MarketRow } from './shopping-model';
import { ShoppingSession } from './shopping-session';
import type { ShoppingStore } from './shopping-store';
import { storeBench, type StoreBench } from './shopping-test-kit';

describe('ShoppingActions', () => {
  let bench: StoreBench;
  let store: ShoppingStore;
  let current: WritableSignal<ShoppingStore | null>;
  let actions: ShoppingActions;

  beforeEach(async () => {
    bench = storeBench();
    store = await bench.open();
    current = signal<ShoppingStore | null>(store);
    TestBed.configureTestingModule({
      providers: [ShoppingActions, { provide: ShoppingSession, useValue: { store: current } }],
    });
    actions = TestBed.inject(ShoppingActions);
  });

  afterEach(() => bench.close());

  const products = () => [...actions.snapshot().products.values()];
  const items = () => [...actions.snapshot().listItems.values()];
  const listRow = () => listSections(actions.snapshot())[0].rows[0];
  const row = () => actions.rows()[0];

  /** The kinds of the operations sent from here on. */
  async function sentBy(write: () => Promise<unknown>): Promise<string[]> {
    await store.settled();
    const before = bench.server.batches.length;
    await write();
    await store.settled();
    return bench.server.batches
      .slice(before)
      .flat()
      .map((operation) => operation.split(':')[0]);
  }

  async function buyingMilk(): Promise<void> {
    await actions.startPurchase(false);
    await actions.quickAdd(parseEntry('leite')!);
    await store.settled();
  }

  it('writes nothing while the store is not open', async () => {
    current.set(null);

    expect(actions.rows()).toEqual([]);
    expect(await actions.ensureProduct('Leite')).toBeNull();
    expect(await actions.addToList('Leite')).toBeNull();
    expect(await actions.quickAdd(parseEntry('leite')!)).toBeNull();
    await actions.startPurchase(true);
    await actions.saveBudget(100);
    await actions.finish(10, null);

    expect(store.snapshot().products.size).toBe(0);
    expect(store.snapshot().purchases.size).toBe(0);
  });

  describe('products', () => {
    it('ignores a blank name', async () => {
      expect(await actions.ensureProduct('   ')).toBeNull();
      expect(products()).toEqual([]);
    });

    it('collapses spaces and reuses the product regardless of accent and case', async () => {
      const first = await actions.ensureProduct('  Pão   de  forma ');
      const second = await actions.ensureProduct('PAO DE FORMA');

      expect(first?.name).toBe('Pão de forma');
      expect(second?.id).toBe(first?.id);
      expect(products()).toHaveLength(1);
    });

    it('gives the category chosen for a product over the one of its name', async () => {
      const guessed = actions.entryCategory('Leite');
      const milk = (await actions.ensureProduct('Leite', 'L'))!;

      await actions.setCategory(milk, 'limpeza');

      expect(guessed).not.toBe('limpeza');
      expect(actions.entryCategory('leite')).toBe('limpeza');
      expect(actions.snapshot().products.get(milk.id)).toMatchObject({ name: 'Leite', unit: 'L' });
    });
  });

  describe('list', () => {
    it('adds one item and writes nothing when it is already there', async () => {
      await actions.addToList('Leite');
      expect(items()).toMatchObject([{ quantity: 1, needed: true }]);

      expect(await sentBy(() => actions.addToList('leite'))).toEqual([]);
      expect(await sentBy(() => actions.addToList('leite', 1))).toEqual([]);
    });

    describe('a past purchase put back', () => {
      const past = (name: string, quantity = 1, unit: string | null = null): MarketRow => ({
        lineId: `line-${name}`,
        product: { id: `past-${name}`, name, section: '', unit, deleted: false },
        quantity,
        unitPrice: 4,
        regularPrice: null,
        promoNote: null,
        picked: true,
      });
      const listed = () =>
        listSections(actions.snapshot())
          .flatMap((section) => section.rows)
          .map((entry) => [entry.product.name, entry.item.quantity])
          .sort();

      it('fills an empty list with the quantities of the purchase', async () => {
        const result = await actions.buyAgain([past('Arroz', 2), past('Leite', 6)]);

        expect(result.added).toHaveLength(2);
        expect(result.already).toBe(0);
        expect(listed()).toEqual([
          ['Arroz', 2],
          ['Leite', 6],
        ]);
      });

      it('leaves what is already on the list as it is', async () => {
        await actions.addToList('Leite', 3);

        const result = await actions.buyAgain([past('Arroz', 2), past('leite', 6)]);

        expect(result.added).toHaveLength(1);
        expect(result.already).toBe(1);
        expect(listed()).toEqual([
          ['Arroz', 2],
          ['Leite', 3],
        ]);
        expect(items()).toHaveLength(2);
      });

      it('gives a weighed product no quantity of its own', async () => {
        await actions.ensureProduct('Banana', 'kg');
        await actions.addToList('Queijo', 2);
        await actions.dropFromList(listRow());

        await actions.buyAgain([past('Banana', 1.37, 'kg'), past('Queijo', 0.4, 'kg')]);

        expect(listed()).toEqual([
          ['Banana', 1],
          ['Queijo', 2],
        ]);
      });

      it('takes back only what entered, even after it was sent', async () => {
        await actions.addToList('Leite', 3);
        const { added } = await actions.buyAgain([past('Arroz', 2), past('Leite', 6)]);
        await store.settled();
        expect(listed()).toHaveLength(2);

        await actions.undoBuyAgain(added);
        await store.settled();

        expect(listed()).toEqual([['Leite', 3]]);
        expect(
          bench.server.rowsOf('listItem').filter((item) => item.payload['needed'] === true),
        ).toHaveLength(1);
      });

      it('writes nothing for an item that already left the list', async () => {
        const { added } = await actions.buyAgain([past('Arroz')]);
        await actions.dropFromList(listRow());

        expect(await sentBy(() => actions.undoBuyAgain(added))).toEqual([]);
      });

      it('waits for the signal and then sends each item once', async () => {
        bench.online = false;
        await actions.buyAgain([past('Arroz', 2), past('Leite')]);
        expect(listed()).toHaveLength(2);
        expect(bench.server.batches).toEqual([]);

        bench.online = true;
        await store.sync();

        expect(bench.server.rowsOf('listItem')).toHaveLength(2);
        expect(store.pendingCount()).toBe(0);
      });
    });

    it('brings a dropped item back with the quantity it had', async () => {
      await actions.addToList('Leite', 4);
      await actions.dropFromList(listRow());
      expect(items()).toMatchObject([{ quantity: 4, needed: false }]);

      await actions.addToList('Leite');

      expect(items()).toMatchObject([{ quantity: 4, needed: true }]);
    });

    it('ignores a quantity that is not positive or did not change', async () => {
      await actions.addToList('Leite', 2);
      const sent = await sentBy(async () => {
        for (const quantity of [0, -1, Number.NaN, 2]) {
          await actions.setListQuantity(listRow(), quantity);
        }
      });

      expect(sent).toEqual([]);
      expect(items()).toMatchObject([{ quantity: 2 }]);
    });

    it('saves a new quantity', async () => {
      await actions.addToList('Leite', 2);

      await actions.setListQuantity(listRow(), 5);

      expect(items()).toMatchObject([{ quantity: 5, needed: true }]);
    });

    it('moves the quantity to the chosen kind', async () => {
      await actions.addToList('Leite', 3);

      await actions.listVariant(listRow(), 'integral');

      const chosen = products().find((product) => product.name === 'Leite integral')!;
      expect(items().find((item) => item.productId === chosen.id)).toMatchObject({
        quantity: 3,
        needed: true,
      });
      expect(items().find((item) => item.productId !== chosen.id)?.needed).toBe(false);
    });

    it('does not overwrite the quantity of the chosen kind with a quantity of one', async () => {
      await actions.addToList('Leite integral', 3);
      await actions.addToList('Leite');
      const generic = listSections(actions.snapshot())[0].rows.find(
        (candidate) => candidate.product.name === 'Leite',
      )!;

      await actions.listVariant(generic, 'integral');

      expect(items().map((item) => [item.quantity, item.needed])).toEqual([
        [3, true],
        [1, false],
      ]);
    });
  });

  describe('market', () => {
    it('keeps the open purchase when asked to start another', async () => {
      await actions.startPurchase(false);
      const id = actions.purchase()?.id;

      await actions.startPurchase(true);

      expect(actions.purchase()?.id).toBe(id);
      expect(actions.snapshot().purchases.size).toBe(1);
    });

    it('writes no line without an open purchase', async () => {
      const milk = await actions.quickAdd(parseEntry('leite 5,49')!);
      await actions.finish(10, null);

      expect(milk?.name.toLowerCase()).toBe('leite');
      expect(actions.snapshot().purchaseItems.size).toBe(0);
    });

    it('marks a promotion only on a line that has a price', async () => {
      await actions.startPurchase(false);

      await actions.quickAdd(parseEntry('leite promo')!);
      expect(row()).toMatchObject({ unitPrice: null, promoNote: null });

      await actions.quickAdd(parseEntry('leite 4,99 promo')!);
      expect(row()).toMatchObject({ unitPrice: 4.99, promoNote: PROMO_NOTE });

      await actions.quickAdd(parseEntry('leite')!);
      expect(row()).toMatchObject({ unitPrice: 4.99, promoNote: PROMO_NOTE });

      await actions.quickAdd(parseEntry('leite 5,49')!);
      expect(row()).toMatchObject({ unitPrice: 5.49, promoNote: null });
    });

    it('trims the promotion text and drops it with the price', async () => {
      await buyingMilk();

      await actions.price(row(), { unitPrice: 5, regularPrice: 7, promoNote: '  clube  ' });
      expect(row()).toMatchObject({ unitPrice: 5, regularPrice: 7, promoNote: 'clube' });

      await actions.price(row(), { unitPrice: 5, promoNote: '   ' });
      expect(row()).toMatchObject({ regularPrice: null, promoNote: null });

      await actions.price(row(), { unitPrice: null, regularPrice: 7, promoNote: 'clube' });
      expect(row()).toMatchObject({ unitPrice: null, regularPrice: null, promoNote: null });
    });

    it('sends nothing for the same price or quantity, or a quantity that is not positive', async () => {
      await buyingMilk();
      await actions.price(row(), { unitPrice: 5 });

      const sent = await sentBy(async () => {
        await actions.price(row(), { unitPrice: 5 });
        await actions.setQuantity(row(), 1);
        await actions.setQuantity(row(), 0);
      });

      expect(sent).toEqual([]);
      expect(row()).toMatchObject({ quantity: 1, unitPrice: 5 });
    });

    it('keeps both the price and the pick tapped right after it', async () => {
      await buyingMilk();
      const drawn = row();

      await Promise.all([actions.price(drawn, { unitPrice: 5 }), actions.toggle(drawn)]);

      expect(row()).toMatchObject({ unitPrice: 5, picked: false });
      expect(actions.snapshot().purchaseItems.size).toBe(1);
    });

    it('goes on writing after a write that failed', async () => {
      await buyingMilk();
      vi.spyOn(store, 'enqueue').mockRejectedValueOnce(new Error('disk full'));

      await expect(actions.toggle(row())).rejects.toThrow('disk full');
      await actions.setQuantity(row(), 3);

      expect(row().quantity).toBe(3);
    });

    it('creates and then deletes the line of a listed item that has none', async () => {
      await actions.startPurchase(true);
      await actions.addToList('Ovos', 12);
      await store.settled();
      expect(row().lineId).toBeNull();

      const sent = await sentBy(() => actions.removeLine(row()));

      expect(sent).toEqual(['purchaseItem', 'purchaseItem']);
      expect(actions.rows()).toEqual([]);
      expect(items()).toMatchObject([{ quantity: 12, needed: true }]);
    });

    it('removes nothing once the purchase is closed', async () => {
      await buyingMilk();
      const line = row();
      await actions.finish(10, null);

      expect(await sentBy(() => actions.removeLine(line))).toEqual([]);
    });

    it('ignores the removal of a line that is already gone', async () => {
      await buyingMilk();
      const gone = row();
      await actions.removeLine(gone);

      expect(await sentBy(() => actions.removeLine(gone))).toEqual([]);
      expect(actions.rows()).toEqual([]);
    });

    it('moves quantity, price and pick to the chosen kind', async () => {
      await buyingMilk();
      await actions.setQuantity(row(), 2);
      await actions.price(row(), { unitPrice: 5 });

      await actions.marketVariant(row(), 'integral');

      expect(actions.rows()).toHaveLength(1);
      expect(row()).toMatchObject({ quantity: 2, unitPrice: 5, picked: true });
      expect(row().product.name.toLowerCase()).toBe('leite integral');
    });

    it('changes nothing when the chosen kind is the product of the line', async () => {
      await actions.startPurchase(false);
      await actions.quickAdd(parseEntry('leite integral')!);
      const line = row();
      vi.spyOn(actions, 'ensureProduct').mockResolvedValueOnce(line.product);

      expect(await sentBy(() => actions.marketVariant(line, 'integral'))).toEqual([]);
      expect(row().lineId).toBe(line.lineId);
    });

    it('saves the budget only when it changes', async () => {
      await actions.startPurchase(false);

      expect(await sentBy(() => actions.saveBudget(null))).toEqual([]);
      expect(await sentBy(() => actions.saveBudget(150))).toEqual(['budget']);
      expect(await sentBy(() => actions.saveBudget(150))).toEqual([]);
      expect(actions.purchase()?.budget).toBe(150);
    });

    it('closes the purchase after the line writes under way', async () => {
      await buyingMilk();

      const sent = await sentBy(() =>
        Promise.all([actions.toggle(row()), actions.finish(10, 'Mercado')]),
      );

      expect(sent).toEqual(['purchaseItem', 'closePurchase']);
      expect(actions.purchase()).toBeUndefined();
    });
  });
});
