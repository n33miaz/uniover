import { signal, type Type } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { ShoppingActions } from './shopping-actions';
import { ShoppingAdviceCard } from './shopping-advice-card';
import { ShoppingEconomizeApi } from './shopping-economize-api';
import { ShoppingHistoryPage } from './shopping-history.page';
import { ShoppingHubPage } from './shopping-hub.page';
import { ShoppingListPage } from './shopping-list.page';
import { ShoppingMarketPage } from './shopping-market.page';
import { marketRows, openPurchase, pickedTotal, purchaseLines } from './shopping-model';
import { ShoppingSession } from './shopping-session';
import type { ShoppingStore } from './shopping-store';
import { storeBench, type StoreBench } from './shopping-test-kit';

describe('Compras: the screens', () => {
  let bench: StoreBench;
  let store: ShoppingStore;
  let el: HTMLElement;
  let fixture: ComponentFixture<unknown>;

  beforeEach(async () => {
    bench = storeBench();
    store = await bench.open();
    for (const [key, name, quantity] of [
      ['milk', 'Leite', 2],
      ['bread', 'Pão', 1],
    ] as const) {
      await store.enqueue('product', key, { name });
      await store.enqueue('listItem', `li-${key}`, { productId: key, quantity, needed: true });
    }
    await store.settled();
  });

  afterEach(() => bench.close());

  async function mount<T>(component: Type<T>): Promise<T> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        ShoppingActions,
        { provide: ShoppingSession, useValue: { store: signal(store) } },
        {
          provide: SessionState,
          useValue: { role: signal('guest'), accountId: () => 'me', needsWelcome: () => false },
        },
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
    return created.componentInstance;
  }

  /** As escritas passam pelo IndexedDB (tarefas, não microtarefas): espera algumas voltas até tudo assentar. */
  async function settle(): Promise<void> {
    for (let round = 0; round < 8; round++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await store.settled();
      await fixture.whenStable();
      fixture.detectChanges();
    }
  }

  const text = (): string => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  const button = (label: string): HTMLButtonElement => {
    const found = Array.from(el.querySelectorAll('button')).find((candidate) =>
      candidate.textContent?.replace(/\s+/g, ' ').trim().startsWith(label),
    );
    if (!found) throw new Error(`sem botão "${label}"`);
    return found;
  };

  async function type(selector: string, value: string): Promise<void> {
    const input = el.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  async function submit(selector: string): Promise<void> {
    el.querySelector<HTMLFormElement>(selector)!.dispatchEvent(new Event('submit'));
    await settle();
  }

  describe('the entry', () => {
    it('offers the list, the market and, smaller, the history and the details', async () => {
      await mount(ShoppingHubPage);
      const links = Array.from(el.querySelectorAll('a')).map((a) => a.getAttribute('href'));
      expect(links).toEqual(['/lista', '/mercado', '/historico', '/detalhes']);
      expect(text()).toContain('2 para comprar');
      expect(text()).toContain('Nova compra');
      expect(text()).toContain('Nenhuma compra ainda');
    });
  });

  describe('the list', () => {
    it('groups by aisle, adds with a quantity in one go, and drops what is at home', async () => {
      await mount(ShoppingListPage);
      const labels = (): string[] =>
        Array.from(el.querySelectorAll('h2')).map((h) => h.textContent!.trim());
      expect(labels()).toEqual(['Padaria', 'Laticínios e frios']);

      await type('input[name="product"]', '3 bananas');
      await submit('form.ui-action-bar');
      expect(labels()).toEqual(['Hortifrúti', 'Padaria', 'Laticínios e frios']);
      expect(text()).toContain('Bananas');
      const banana = [...store.snapshot().products.values()].find((p) => p.name === 'Bananas')!;
      expect(banana.section).toBe('hortifruti');
      expect(
        [...store.snapshot().listItems.values()].find((i) => i.productId === banana.id)?.quantity,
      ).toBe(3);

      // O primeiro "Já tenho" é o das bananas (o hortifrúti vem primeiro).
      button('Já Tenho').click();
      await settle();
      expect(labels()).toEqual(['Padaria', 'Laticínios e frios']);
    });

    it('goes to the market with the list in one tap, opening one purchase only', async () => {
      await mount(ShoppingListPage);
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      const enqueue = vi.spyOn(store, 'enqueue');
      const go = button('Ir ao Mercado com a Lista');
      go.click();
      go.click();
      await settle();

      expect(enqueue.mock.calls.filter(([kind]) => kind === 'openPurchase')).toHaveLength(1);
      const purchase = openPurchase(store.snapshot())!;
      expect(purchase.fromList).toBe(true);
      expect(marketRows(store.snapshot(), purchase)).toHaveLength(2);
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/compras/mercado');
      expect(el.querySelector('a[href="/compras/mercado"]')?.textContent).toContain(
        'Continuar a Compra',
      );
    });

    it('suggests what the group bought and common names while typing', async () => {
      await mount(ShoppingListPage);
      await type('input[name="product"]', 'lei');
      const chips = Array.from(el.querySelectorAll('.chips .chip')).map((c) =>
        c.textContent!.trim(),
      );
      expect(chips[0]).toBe('Leite');
      expect(chips).toContain('Leite condensado');
    });

    it('asks the kind of a generic item, one tap to choose or to skip', async () => {
      await mount(ShoppingListPage);
      await type('input[name="product"]', 'café');
      await submit('form.ui-action-bar');
      expect(text()).toContain('Café:');

      button('extraforte').click();
      await settle();
      expect(text()).toContain('Café extraforte');
      expect(text()).not.toContain('Café:');
    });

    it('shows an item named "constructor" without kinds, in the bar and in the sheet', async () => {
      await mount(ShoppingListPage);
      await type('input[name="product"]', 'constructor');
      await submit('form.ui-action-bar');

      expect(text()).toContain('Constructor');
      expect(text()).not.toContain('Constructor:');

      const row = Array.from(el.querySelectorAll<HTMLButtonElement>('button.open')).find((b) =>
        b.textContent!.includes('Constructor'),
      )!;
      row.click();
      await settle();
      expect(el.querySelector('dialog')!.hasAttribute('open')).toBe(true);
      expect(el.querySelector('dialog')!.textContent).not.toContain('Qual tipo?');
    });
  });

  describe('the market', () => {
    it('asks first: the list or from scratch', async () => {
      await mount(ShoppingMarketPage);
      expect(text()).toContain('Usar a Lista');
      expect(text()).toContain('2 para pegar');

      button('Começar do Zero').click();
      await settle();
      const purchase = openPurchase(store.snapshot())!;
      expect(purchase.fromList).toBe(false);
      expect(marketRows(store.snapshot(), purchase)).toEqual([]);
      expect(text()).toContain('Carrinho Vazio');
    });

    it('one field puts item, quantity and price, already picked, and the total follows', async () => {
      await mount(ShoppingMarketPage);
      button('Usar a Lista').click();
      await settle();

      await type('input[name="entry"]', 'arroz 2x 12,90');
      expect(el.querySelector('.preview')?.textContent).toContain('Arroz · 2 · R$');
      await submit('form.ui-action-bar');

      const purchase = openPurchase(store.snapshot())!;
      const rice = marketRows(store.snapshot(), purchase).find((r) => r.product.name === 'Arroz')!;
      expect(rice).toMatchObject({ quantity: 2, unitPrice: 12.9, picked: true });
      expect(el.querySelector('.total strong')?.textContent).toContain('25,80');
      expect(text()).toContain('No Carrinho');
    });

    it('shows the line total before adding, and a package weight stays in the name', async () => {
      await mount(ShoppingMarketPage);
      button('Começar do Zero').click();
      await settle();

      await type('input[name="entry"]', 'banana 1,2kg 6,99');
      expect(el.querySelector('.preview')?.textContent).toContain('total R$');
      expect(el.querySelector('.preview')?.textContent).toContain('8,39');
      await type('input[name="entry"]', 'arroz 5kg 24,90');
      expect(el.querySelector('.preview')?.textContent).toContain('Arroz 5kg');
      expect(el.querySelector('.preview')?.textContent).toContain('24,90');
      await submit('form.ui-action-bar');

      const purchase = openPurchase(store.snapshot())!;
      const rice = marketRows(store.snapshot(), purchase).find(
        (r) => r.product.name === 'Arroz 5kg',
      )!;
      expect(rice).toMatchObject({ quantity: 1, unitPrice: 24.9, picked: true });
      expect(rice.product.unit ?? null).toBeNull();
      expect(el.querySelector('.total strong')?.textContent).toContain('24,90');

      await type('input[name="entry"]', 'pão 10');
      await submit('form.ui-action-bar');
      const bread = marketRows(store.snapshot(), purchase).find((r) => r.product.name === 'Pão')!;
      expect(bread).toMatchObject({ quantity: 10, unitPrice: null });
    });

    it('refuses a regular price that is not above the price paid', async () => {
      await mount(ShoppingMarketPage);
      button('Usar a Lista').click();
      await settle();

      el.querySelector<HTMLButtonElement>('button.price')!.click();
      await settle();
      const dialog = el.querySelector('dialog')!;
      await type('#shopping-sheet-price', '5,49');
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent!.trim() === 'Promoção')!
        .click();
      fixture.detectChanges();
      await type('dialog input[aria-label="Preço normal"]', '4,99');
      await submit('dialog form');

      expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('maior que o de agora');
      const purchase = openPurchase(store.snapshot())!;
      expect(marketRows(store.snapshot(), purchase).every((r) => r.unitPrice === null)).toBe(true);
    });

    it('typing an item that came from the list picks it, keeping the list quantity', async () => {
      await mount(ShoppingMarketPage);
      button('Usar a Lista').click();
      await settle();

      await type('input[name="entry"]', 'leite 5,49');
      await submit('form.ui-action-bar');

      const purchase = openPurchase(store.snapshot())!;
      const milk = marketRows(store.snapshot(), purchase).filter((r) => r.product.name === 'Leite');
      expect(milk).toHaveLength(1);
      expect(milk[0]).toMatchObject({ quantity: 2, unitPrice: 5.49, picked: true });
    });

    it('a tap on the item picks it; the price opens the sheet with the promotion', async () => {
      await mount(ShoppingMarketPage);
      button('Usar a Lista').click();
      await settle();

      el.querySelector<HTMLButtonElement>('button.pick')!.click();
      await settle();
      expect(el.querySelectorAll('.cart li')).toHaveLength(1);

      el.querySelector<HTMLButtonElement>('button.price')!.click();
      await settle();
      const dialog = el.querySelector('dialog')!;
      expect(dialog.hasAttribute('open')).toBe(true);
      await type('#shopping-sheet-price', '4,99');
      Array.from(dialog.querySelectorAll('button'))
        .find((b) => b.textContent!.includes('Leve 3 pague 2'))!
        .click();
      fixture.detectChanges();
      expect(dialog.textContent).toContain('Sai R$');
      await submit('dialog form');

      const purchase = openPurchase(store.snapshot())!;
      const row = marketRows(store.snapshot(), purchase).find((r) => r.unitPrice !== null)!;
      expect(row).toMatchObject({
        unitPrice: 3.33,
        regularPrice: 4.99,
        promoNote: 'leve 3 pague 2',
      });
    });

    it('closes the purchase with the total and goes to the history', async () => {
      await mount(ShoppingMarketPage);
      button('Usar a Lista').click();
      await settle();
      await type('input[name="entry"]', 'leite 5,49');
      await submit('form.ui-action-bar');

      button('Terminei').click();
      await settle();
      await type('#shopping-store', 'Mercado da Esquina');
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      await submit('form.finish');

      expect(openPurchase(store.snapshot())).toBeUndefined();
      expect(navigate).toHaveBeenCalledWith('/compras/historico');
    });

    it('uses the free amount as the budget to the cent', async () => {
      await store.enqueue('openPurchase', 'p1', {});
      await store.settled();
      await mount(ShoppingMarketPage);

      fixture.debugElement
        .query((node) => node.componentInstance instanceof ShoppingAdviceCard)
        .componentInstance.useAsBudget.emit(25603 / 100);
      await settle();

      expect(openPurchase(store.snapshot())!.budget).toBe(256.03);
    });
  });

  describe('adding what is already there, and taking an item out of the purchase', () => {
    const listItem = (productId: string) =>
      [...store.snapshot().listItems.values()].find((i) => i.productId === productId)!;

    const names = (): string[] =>
      marketRows(store.snapshot(), openPurchase(store.snapshot())!).map((r) => r.product.name);

    const row = (name: string) =>
      marketRows(store.snapshot(), openPurchase(store.snapshot())!).find(
        (r) => r.product.name === name,
      )!;

    async function startFromList(): Promise<ShoppingActions> {
      await mount(ShoppingMarketPage);
      button('Usar a Lista').click();
      await settle();
      return TestBed.inject(ShoppingActions);
    }

    it('adding an item already on the list keeps its quantity', async () => {
      await mount(ShoppingListPage);
      await type('input[name="product"]', 'leite');
      await submit('form.ui-action-bar');
      expect(listItem('milk')).toMatchObject({ quantity: 2, needed: true });

      await type('input[name="product"]', '3 leite');
      await submit('form.ui-action-bar');
      expect(listItem('milk').quantity).toBe(3);

      await type('input[name="product"]', '1 leite');
      await submit('form.ui-action-bar');
      expect(listItem('milk').quantity).toBe(1);
    });

    it('a typed 1 also sets the quantity of an item returning to the list', async () => {
      await store.enqueue('listItem', 'li-milk', {
        productId: 'milk',
        quantity: 2,
        needed: false,
      });
      await mount(ShoppingListPage);
      await type('input[name="product"]', '1 leite');
      await submit('form.ui-action-bar');
      expect(listItem('milk')).toMatchObject({ quantity: 1, needed: true });
    });

    it('choosing a kind already on the list keeps the quantity of that kind', async () => {
      await store.enqueue('product', 'whole', { name: 'Leite integral' });
      await store.enqueue('listItem', 'li-whole', {
        productId: 'whole',
        quantity: 3,
        needed: true,
      });
      await store.enqueue('listItem', 'li-milk', { productId: 'milk', quantity: 1, needed: true });
      await mount(ShoppingListPage);
      const actions = TestBed.inject(ShoppingActions);
      await actions.listVariant(
        { item: listItem('milk'), product: store.snapshot().products.get('milk')! },
        'integral',
      );
      await settle();
      expect(listItem('whole')).toMatchObject({ quantity: 3, needed: true });
    });

    it('a typed 1 in the market sets the quantity of a line', async () => {
      await startFromList();
      await type('input[name="entry"]', '1 leite');
      await submit('form.ui-action-bar');
      expect(row('Leite')).toMatchObject({ quantity: 1, picked: true });
    });

    it('removing a line that came from the list takes it out of the market', async () => {
      const actions = await startFromList();
      await actions.removeLine(row('Leite'));
      await settle();
      expect(names()).toEqual(['Pão']);
      expect(listItem('milk')).toMatchObject({ quantity: 2, needed: true });
    });

    it('removing an item listed after the purchase began leaves it on the list', async () => {
      const actions = await startFromList();
      await store.enqueue('product', 'eggs', { name: 'Ovos' });
      await store.enqueue('listItem', 'li-eggs', { productId: 'eggs', quantity: 12, needed: true });
      await settle();
      expect(row('Ovos').lineId).toBeNull();

      await actions.removeLine(row('Ovos'));
      await settle();
      expect(names()).not.toContain('Ovos');
      expect(listItem('eggs')).toMatchObject({ quantity: 12, needed: true });
    });

    it('removing without signal still holds after the line is sent', async () => {
      const actions = await startFromList();
      await store.enqueue('product', 'eggs', { name: 'Ovos' });
      await store.enqueue('listItem', 'li-eggs', { productId: 'eggs', quantity: 12, needed: true });
      await settle();

      bench.online = false;
      await actions.toggle(row('Ovos'));
      await actions.removeLine(row('Ovos'));
      await settle();
      expect(names()).not.toContain('Ovos');

      bench.online = true;
      await store.sync();
      await settle();
      expect(names()).not.toContain('Ovos');
      expect(listItem('eggs').needed).toBe(true);
    });

    it('choosing a kind replaces the generic item in the purchase', async () => {
      const actions = await startFromList();
      await actions.marketVariant(row('Leite'), 'integral');
      await settle();
      expect(names().filter((name) => name.startsWith('Leite'))).toEqual(['Leite integral']);
      expect(row('Leite integral').quantity).toBe(2);
      expect(listItem('milk').needed).toBe(true);
    });
  });

  describe('the history', () => {
    it('lists the closed purchases compactly and opens one on a tap', async () => {
      await store.enqueue('openPurchase', 'p1', {});
      await store.settled();
      const line = [...store.snapshot().purchaseItems.values()].find(
        (l) => l.productId === 'milk',
      )!;
      await store.enqueue(
        'purchaseItem',
        line.id,
        { productId: 'milk', quantity: 2, unitPrice: 5, picked: true },
        'p1',
      );
      await store.enqueue('closePurchase', 'p1', { totalPaid: 10, store: 'Mercado' });
      await store.settled();

      await mount(ShoppingHistoryPage);
      expect(text()).toContain('Mercado');
      expect(text()).toContain('R$ 10,00');
      expect(text()).not.toContain('Leite');

      el.querySelector<HTMLButtonElement>('button.trip')!.click();
      await settle();
      expect(text()).toContain('Leite');
      expect(text()).toContain('2 × R$ 5,00');
    });

    it('shows each line with the same rounding as the total', async () => {
      await store.enqueue('openPurchase', 'p1', {});
      await store.settled();
      const line = [...store.snapshot().purchaseItems.values()].find(
        (l) => l.productId === 'milk',
      )!;
      await store.enqueue(
        'purchaseItem',
        line.id,
        { productId: 'milk', quantity: 0.5, unitPrice: 0.57, picked: true },
        'p1',
      );
      await store.settled();
      const total = pickedTotal(purchaseLines(store.snapshot(), 'p1'));
      await store.enqueue('closePurchase', 'p1', { totalPaid: total, store: null });
      await store.settled();

      await mount(ShoppingHistoryPage);
      el.querySelector<HTMLButtonElement>('button.trip')!.click();
      await settle();

      const amount = (selector: string) =>
        el.querySelector(selector)!.textContent!.replace(/\s/g, ' ').trim();
      expect(amount('.detail .money')).toBe(amount('button.trip .money'));
    });
  });
});
