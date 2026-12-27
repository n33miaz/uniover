import { signal, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { ShoppingActions } from './shopping-actions';
import { ShoppingEconomizeApi } from './shopping-economize-api';
import { ShoppingListPage } from './shopping-list.page';
import { ShoppingMarketPage } from './shopping-market.page';
import { marketRows, openPurchase, type MarketRow } from './shopping-model';
import { ShoppingSession } from './shopping-session';
import type { ShoppingStore } from './shopping-store';
import { storeBench, type StoreBench } from './shopping-test-kit';

describe('Compras: the item sheet', () => {
  let bench: StoreBench;
  let store: ShoppingStore;
  let el: HTMLElement;
  let fixture: ComponentFixture<unknown>;

  beforeEach(async () => {
    bench = storeBench();
    store = await bench.open();
    await store.enqueue('product', 'milk', { name: 'Leite' });
    await store.enqueue('listItem', 'li-milk', { productId: 'milk', quantity: 2, needed: true });
    await store.settled();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    bench.close();
  });

  async function mount<T>(component: Type<T>): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        ShoppingActions,
        { provide: ShoppingSession, useValue: { store: signal(store) } },
        { provide: SessionState, useValue: { role: signal('guest') } },
        {
          provide: ShoppingEconomizeApi,
          useValue: { advice: async () => ({ available: false, reason: 'disabled' }) },
        },
      ],
    });
    const created = TestBed.createComponent(component);
    fixture = created as ComponentFixture<unknown>;
    el = created.nativeElement as HTMLElement;
    await settle();
  }

  async function settle(): Promise<void> {
    for (let round = 0; round < 8; round++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await store.settled();
      await fixture.whenStable();
      fixture.detectChanges();
    }
  }

  const dialog = (): HTMLDialogElement => el.querySelector('dialog')!;

  const field = (selector: string): HTMLInputElement =>
    el.querySelector<HTMLInputElement>(selector)!;

  async function click(selector: string, label = ''): Promise<void> {
    const found = Array.from(el.querySelectorAll<HTMLButtonElement>(selector)).find((candidate) =>
      candidate.textContent?.replace(/\s+/g, ' ').trim().startsWith(label),
    );
    if (!found) throw new Error(`no button "${selector} ${label}"`);
    found.click();
    await settle();
  }

  function type(selector: string, value: string): void {
    const input = field(selector);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  async function save(): Promise<void> {
    dialog().querySelector('form')!.dispatchEvent(new Event('submit'));
    await settle();
  }

  const row = (): MarketRow =>
    marketRows(store.snapshot(), openPurchase(store.snapshot())!).find(
      (candidate) => candidate.product.id === 'milk',
    )!;

  /** A change that arrives while the sheet is open. */
  async function news(type: string, id: string, payload: Record<string, unknown>): Promise<void> {
    await store.enqueue(type as 'purchaseItem', id, payload, openPurchase(store.snapshot())?.id);
    await settle();
  }

  async function openMarketSheet(): Promise<void> {
    await mount(ShoppingMarketPage);
    await click('button.choice', 'Usar a Lista');
    await click('button.price');
  }

  describe('the chosen category', () => {
    const chosen = (): HTMLElement =>
      dialog().querySelector<HTMLElement>('.chip[aria-pressed="true"]')!;

    /** Every chip starts 480 px into a 300 px row: centring one from zero lands on 370. */
    function layOut(): void {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.matches('.chip') ? new DOMRect(500, 0, 80, 44) : new DOMRect(20, 0, 300, 44);
      });
    }

    it('has the focus when the sheet opens, so a late reveal of the focus keeps it in view', async () => {
      await mount(ShoppingListPage);
      await click('button.open');

      expect(chosen().textContent).toContain('Laticínios');
      expect(document.activeElement).toBe(chosen());
    });

    it('is centred again when the category arrives after the sheet opened', async () => {
      layOut();
      await mount(ShoppingListPage);
      await click('button.open');
      const chips = chosen().parentElement!;
      chips.scrollLeft = 0;

      await news('product', 'milk', { name: 'Leite', section: 'higiene' });

      expect(chosen().textContent).toContain('Higiene');
      expect(chips.scrollLeft).toBe(370);
    });

    it.each(['pointerdown', 'wheel', 'keydown'])(
      'does not pull the row back after the person used it (%s)',
      async (gesture) => {
        layOut();
        await mount(ShoppingListPage);
        await click('button.open');
        const chips = chosen().parentElement!;
        chips.dispatchEvent(new Event(gesture, { bubbles: true }));
        chips.scrollLeft = 12;

        await news('product', 'milk', { name: 'Leite', section: 'higiene' });

        expect(chosen().textContent).toContain('Higiene');
        expect(chips.scrollLeft).toBe(12);
      },
    );
  });

  describe('typed values', () => {
    it('keeps the typed price when the category changes or the feed brings news', async () => {
      await openMarketSheet();
      type('#shopping-sheet-price', '7,30');
      type('#shopping-sheet-quantity', '5');

      await click('dialog button.chip', 'Padaria');
      expect(field('#shopping-sheet-price').value).toBe('7,30');
      expect(field('#shopping-sheet-quantity').value).toBe('5');

      await news('product', 'milk', { name: 'Leite fresco' });
      expect(dialog().textContent).toContain('Leite fresco');
      expect(field('#shopping-sheet-price').value).toBe('7,30');
      expect(field('#shopping-sheet-quantity').value).toBe('5');

      await save();
      expect(row()).toMatchObject({ quantity: 5, unitPrice: 7.3 });
    });

    it('keeps the typed quantity in the list when the category changes', async () => {
      await mount(ShoppingListPage);
      await click('button.open');
      type('#shopping-sheet-quantity', '5');

      await click('dialog button.chip', 'Padaria');

      expect(field('#shopping-sheet-quantity').value).toBe('5');
    });

    it('fills the fields again when the sheet opens again', async () => {
      await openMarketSheet();
      type('#shopping-sheet-price', '7,30');
      await click('dialog button[type="submit"]');
      expect(dialog().hasAttribute('open')).toBe(false);
      await news('purchaseItem', row().lineId!, {
        productId: 'milk',
        quantity: 4,
        unitPrice: 8,
        picked: false,
      });

      await click('button.price');

      expect(field('#shopping-sheet-price').value).toBe('8,00');
      expect(field('#shopping-sheet-quantity').value).toBe('4');
    });
  });

  describe('fields nobody touched', () => {
    const priced = { productId: 'milk', quantity: 2, unitPrice: 5.49, picked: false };

    it('saves only the quantity when the price arrived with the sheet open', async () => {
      await openMarketSheet();
      await news('purchaseItem', row().lineId!, priced);

      type('#shopping-sheet-quantity', '3');
      await save();

      expect(row()).toMatchObject({ quantity: 3, unitPrice: 5.49 });
    });

    it('saves only the price when the quantity arrived with the sheet open', async () => {
      await openMarketSheet();
      await news('purchaseItem', row().lineId!, { ...priced, unitPrice: null, quantity: 6 });

      type('#shopping-sheet-price', '7,30');
      await save();

      expect(row()).toMatchObject({ quantity: 6, unitPrice: 7.3 });
    });

    it('saves nothing when nothing was touched', async () => {
      await openMarketSheet();
      await news('purchaseItem', row().lineId!, { ...priced, quantity: 6 });

      await save();

      expect(row()).toMatchObject({ quantity: 6, unitPrice: 5.49 });
      expect(dialog().hasAttribute('open')).toBe(false);
    });

    it('still clears a price the person erased', async () => {
      await openMarketSheet();
      await save();
      await news('purchaseItem', row().lineId!, priced);
      await click('button.price');

      type('#shopping-sheet-price', '');
      await save();

      expect(row()).toMatchObject({ quantity: 2, unitPrice: null });
    });

    it('keeps the list quantity that arrived with the sheet open', async () => {
      await mount(ShoppingListPage);
      await click('button.open');
      await news('listItem', 'li-milk', { productId: 'milk', quantity: 6, needed: true });

      await save();

      expect(store.snapshot().listItems.get('li-milk')).toMatchObject({ quantity: 6 });
    });
  });

  describe('a promotion without a regular price', () => {
    it('keeps the promotion of a line when only the quantity changes', async () => {
      await mount(ShoppingMarketPage);
      await click('button.choice', 'Usar a Lista');
      type('input[name="entry"]', 'leite 5,49 promo');
      el.querySelector('form.ui-action-bar')!.dispatchEvent(new Event('submit'));
      await settle();
      const note = row().promoNote;
      expect(note).toBeTruthy();

      await click('button.price');
      type('#shopping-sheet-quantity', '3');
      await save();

      expect(row()).toMatchObject({ quantity: 3, unitPrice: 5.49, promoNote: note });
    });
  });

  describe('when the item goes away', () => {
    it('closes the sheet when its item leaves the purchase', async () => {
      await openMarketSheet();
      await click('dialog button[type="submit"]');
      await news('purchaseItem', 'line-milk', { productId: 'milk', quantity: 2, picked: false });
      await click('button.price');
      expect(dialog().hasAttribute('open')).toBe(true);

      await news('purchaseItem', row().lineId!, {
        productId: 'milk',
        quantity: 2,
        picked: false,
        deleted: true,
      });
      await news('listItem', 'li-milk', { productId: 'milk', quantity: 2, needed: false });
      expect(dialog().hasAttribute('open')).toBe(false);

      await news('listItem', 'li-milk', { productId: 'milk', quantity: 2, needed: true });
      expect(dialog().hasAttribute('open')).toBe(false);
    });

    it('does not open the sheet by itself in a later purchase', async () => {
      await openMarketSheet();

      await TestBed.inject(ShoppingActions).finish(0, null);
      await settle();
      await click('button.choice', 'Começar do Zero');
      await news('purchaseItem', 'line-later', { productId: 'milk', quantity: 1, picked: false });

      expect(dialog().hasAttribute('open')).toBe(false);
    });

    it('closes the sheet when the feed swaps the purchase in one page', async () => {
      await openMarketSheet();
      const [current] = bench.server.rowsOf('purchase');

      bench.server.put('purchase', current.id, { ...current.payload, status: 'closed' });
      bench.server.put('purchase', 'next-purchase', { ...current.payload, status: 'open' });
      await store.sync();
      await settle();

      expect(openPurchase(store.snapshot())?.id).toBe('next-purchase');
      expect(dialog().hasAttribute('open')).toBe(false);
    });

    it('closes the list sheet when its item leaves the list', async () => {
      await mount(ShoppingListPage);
      await click('button.open');

      await news('listItem', 'li-milk', { productId: 'milk', quantity: 2, needed: false });
      expect(dialog()?.hasAttribute('open') ?? false).toBe(false);

      await news('listItem', 'li-milk', { productId: 'milk', quantity: 2, needed: true });
      expect(dialog().hasAttribute('open')).toBe(false);
    });
  });

  describe('the quantity buttons', () => {
    const quantity = (): string => field('#shopping-sheet-quantity').value;
    const more = (): Promise<void> => click('dialog button[aria-label="Mais"]');
    const less = (): Promise<void> => click('dialog button[aria-label="Menos"]');

    it('steps whole units and never reaches zero', async () => {
      await mount(ShoppingListPage);
      await click('button.open');

      await more();
      expect(quantity()).toBe('3');
      await less();
      await less();
      await less();
      expect(quantity()).toBe('1');
    });

    it('steps a tenth of a kilo, written with a comma', async () => {
      await store.enqueue('product', 'milk', { name: 'Leite', unit: 'kg' });
      await mount(ShoppingListPage);
      await click('button.open');

      await more();
      expect(quantity()).toBe('2,1');
      await less();
      await less();
      expect(quantity()).toBe('1,9');
    });

    it('starts again from one when the field is not a number', async () => {
      await mount(ShoppingListPage);
      await click('button.open');
      type('#shopping-sheet-quantity', 'muito');

      await more();

      expect(quantity()).toBe('2');
    });
  });

  describe('the price and its promotion', () => {
    const price = (): string => field('#shopping-sheet-price').value;
    const pressed = (label: string): string | null | undefined =>
      Array.from(dialog().querySelectorAll('button.chip'))
        .find((chip) => chip.textContent?.trim() === label)
        ?.getAttribute('aria-pressed');

    it('opens with the cursor on the price when the price of the line was tapped', async () => {
      await openMarketSheet();

      expect(document.activeElement).toBe(field('#shopping-sheet-price'));
    });

    it('saves "leve 2 pague 1" and shows the sticker price when it opens again', async () => {
      await openMarketSheet();
      type('#shopping-sheet-price', '10,00');
      await click('dialog button.chip', 'Leve 2 pague 1');
      expect(dialog().querySelector('.hint')?.textContent).toContain('5,00');
      await save();
      expect(row()).toMatchObject({
        unitPrice: 5,
        regularPrice: 10,
        promoNote: 'leve 2 pague 1',
      });

      await click('button.price');

      expect(price()).toBe('10,00');
      expect(pressed('Leve 2 pague 1')).toBe('true');
      expect(dialog().textContent).toContain('Preço da etiqueta');
    });

    it('drops the promotion that was switched off', async () => {
      await openMarketSheet();
      type('#shopping-sheet-price', '10,00');
      await click('dialog button.chip', 'Leve 3 pague 2');
      await save();
      await click('button.price');

      await click('dialog button.chip', 'Leve 3 pague 2');
      expect(dialog().querySelector('.hint')).toBeNull();
      await save();

      expect(row()).toMatchObject({ unitPrice: 10, regularPrice: null, promoNote: null });
    });

    it('saves only the price when "leve N pague M" lowers nothing', async () => {
      await openMarketSheet();
      type('#shopping-sheet-price', '0');
      await click('dialog button.chip', 'Leve 3 pague 2');

      await save();

      expect(row()).toMatchObject({ unitPrice: 0, regularPrice: null, promoNote: null });
    });

    it('saves a promotion whose regular price was left empty', async () => {
      await openMarketSheet();
      type('#shopping-sheet-price', '5,49');
      await click('dialog button.chip', 'Promoção');

      await save();

      expect(row()).toMatchObject({
        unitPrice: 5.49,
        regularPrice: null,
        promoNote: 'preço de promoção',
      });
    });

    it('refuses a regular price that is not money and stays open', async () => {
      await openMarketSheet();
      type('#shopping-sheet-price', '5,49');
      await click('dialog button.chip', 'Promoção');
      type('input[aria-label="Preço normal"]', 'abc');

      await save();

      expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('Digite um valor');
      expect(dialog().hasAttribute('open')).toBe(true);
      expect(row().unitPrice).toBeNull();
    });
  });

  describe('the last price paid', () => {
    const line = (): HTMLElement | null => dialog().querySelector('#shopping-sheet-last-price');
    const said = (): string | undefined => line()?.textContent?.replace(/\s+/g, ' ').trim();

    /** A past purchase of the milk; the year is always written, because it is never the current one. */
    async function paidBefore(purchase: Record<string, unknown> = {}): Promise<void> {
      bench.server.put('purchase', 'past', {
        status: 'closed',
        store: 'Mercado A',
        closedAt: '2025-11-10T12:00:00',
        deleted: false,
        ...purchase,
      });
      bench.server.put('purchaseItem', 'past-milk', {
        purchaseId: 'past',
        productId: 'milk',
        quantity: 1,
        unitPrice: 5.49,
        picked: true,
        deleted: false,
      });
      await store.sync();
      await store.settled();
    }

    it('says the price, the day and the store, and describes the price field', async () => {
      await paidBefore();
      await openMarketSheet();

      expect(said()).toBe('Último preço: R$ 5,49 em 10 de nov. de 2025, Mercado A');
      expect(field('#shopping-sheet-price').getAttribute('aria-describedby')).toBe(line()!.id);
    });

    it.each([null, ''])('says only the price and the day when the store is %j', async (place) => {
      await paidBefore({ store: place });
      await openMarketSheet();

      expect(said()).toBe('Último preço: R$ 5,49 em 10 de nov. de 2025');
    });

    it('says nothing about a product never bought', async () => {
      await openMarketSheet();

      expect(line()).toBeNull();
      expect(dialog().textContent).not.toContain('Último preço');
      expect(field('#shopping-sheet-price').hasAttribute('aria-describedby')).toBe(false);
    });

    // The instant is built from the local clock and sent in UTC, as the server writes it.
    it.each([
      [new Date(2025, 10, 10, 23, 59, 59), '10 de nov. de 2025'],
      [new Date(2025, 10, 11, 0, 0, 0), '11 de nov. de 2025'],
    ])('gives the day of the device near midnight (%s)', async (closedAt, day) => {
      await paidBefore({ closedAt: closedAt.toISOString() });
      await openMarketSheet();

      expect(said()).toContain(`em ${day}, Mercado A`);
    });

    it('keeps a long store name whole', async () => {
      const place = 'M'.repeat(80);
      await paidBefore({ store: place });
      await openMarketSheet();

      expect(said()).toContain(place);
    });
  });

  describe('leaving the sheet', () => {
    it('takes the item out of the purchase and closes', async () => {
      await openMarketSheet();

      await click('dialog button', 'Tirar da Compra');

      expect(dialog().hasAttribute('open')).toBe(false);
      expect(el.querySelector('button.price')).toBeNull();
    });

    it('closes on Escape without saving what was typed', async () => {
      await openMarketSheet();
      type('#shopping-sheet-price', '7,30');
      const cancel = new Event('cancel', { cancelable: true });

      dialog().dispatchEvent(cancel);
      await settle();

      expect(cancel.defaultPrevented).toBe(true);
      expect(dialog().hasAttribute('open')).toBe(false);
      expect(row().unitPrice).toBeNull();
    });
  });
});
