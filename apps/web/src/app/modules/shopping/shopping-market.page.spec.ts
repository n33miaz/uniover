import { signal, type WritableSignal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router } from '@angular/router';
import { SessionState } from '../../core/session/session-state';
import { ShoppingActions } from './shopping-actions';
import { ShoppingEconomizeApi } from './shopping-economize-api';
import { ShoppingMarketPage } from './shopping-market.page';
import { ShoppingOpening } from './shopping-opening';
import { marketRows, openPurchase } from './shopping-model';
import { ShoppingSession } from './shopping-session';
import type { ShoppingStore } from './shopping-store';
import { storeBench, type StoreBench } from './shopping-test-kit';

describe('ShoppingMarketPage', () => {
  let bench: StoreBench;
  let store: ShoppingStore;
  let storeValue: WritableSignal<ShoppingStore | null>;
  let failedValue: WritableSignal<boolean>;
  let retries = 0;
  let fixture: ComponentFixture<ShoppingMarketPage>;
  let el: HTMLElement;

  async function mount(): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        ShoppingActions,
        {
          provide: ShoppingSession,
          useValue: {
            store: storeValue,
            failed: failedValue,
            retry: () => {
              retries++;
            },
          },
        },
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
    fixture = TestBed.createComponent(ShoppingMarketPage);
    el = fixture.nativeElement as HTMLElement;
    await settle();
  }

  /** O IndexedDB grava em tarefas, não em microtarefas: espera até as escritas aparecerem na tela. */
  async function settle(): Promise<void> {
    for (let round = 0; round < 8; round++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await storeValue()?.settled();
      await fixture.whenStable();
      fixture.detectChanges();
    }
  }

  const text = (): string => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  const hasButton = (label: string): boolean =>
    Array.from(el.querySelectorAll('button')).some((candidate) =>
      candidate.textContent?.replace(/\s+/g, ' ').trim().startsWith(label),
    );

  const button = (label: string): HTMLButtonElement => {
    const found = Array.from(el.querySelectorAll('button')).find((candidate) =>
      candidate.textContent?.replace(/\s+/g, ' ').trim().startsWith(label),
    );
    if (!found) throw new Error(`sem botão "${label}"`);
    return found;
  };

  async function typeInput(selector: string, value: string): Promise<void> {
    const input = el.querySelector<HTMLInputElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  async function submit(selector: string): Promise<void> {
    el.querySelector<HTMLFormElement>(selector)!.dispatchEvent(new Event('submit'));
    await settle();
  }

  beforeEach(async () => {
    bench = storeBench();
    store = await bench.open();
    await store.enqueue('product', 'milk', { name: 'Leite' });
    await store.enqueue('listItem', 'li-milk', { productId: 'milk', quantity: 2, needed: true });
    await store.settled();
    storeValue = signal(store);
    failedValue = signal(false);
    retries = 0;
  });

  afterEach(() => bench.close());

  describe('with no purchase open', () => {
    it('asks whether to use the list or start from scratch', async () => {
      await mount();

      expect(text()).toContain('Usar a Lista');
      expect(text()).toContain('1 para pegar');
      expect(text()).toContain('Começar do Zero');
      expect(hasButton('Terminei')).toBe(false);

      button('Começar do Zero').click();
      await settle();

      const purchase = openPurchase(store.snapshot())!;
      expect(purchase.fromList).toBe(false);
      expect(marketRows(store.snapshot(), purchase)).toEqual([]);
      expect(text()).toContain('Carrinho Vazio');
    });

    it('shows the empty cart and a zero total when the purchase has no lines yet', async () => {
      await store.enqueue('openPurchase', 'p1', { fromList: false });
      await store.settled();
      await mount();

      expect(text()).toContain('Carrinho Vazio');
      expect(text()).toContain('R$ 0,00');
      expect(el.querySelector('.totals')).not.toBeNull();
      expect(hasButton('Terminei')).toBe(false);
    });
  });

  describe('loading and errors', () => {
    it('waits in the shape of the screen while the store is not open yet', async () => {
      storeValue.set(null);
      await mount();

      const opening = fixture.debugElement.query(By.directive(ShoppingOpening));
      expect(opening).not.toBeNull();
      expect((opening.componentInstance as ShoppingOpening).shape()).toBe('market');
      expect(el.querySelector('.totals')).toBeNull();
      expect(hasButton('Usar a Lista')).toBe(false);
    });

    it('says why the store did not open and offers to try again', async () => {
      storeValue.set(null);
      failedValue.set(true);
      await mount();

      expect(text()).toContain('Não foi possível abrir a lista neste aparelho.');
      expect(text()).toContain('Tentar de Novo');
      expect(retries).toBe(0);

      button('Tentar de Novo').click();
      expect(retries).toBe(1);

      storeValue.set(store);
      failedValue.set(false);
      await settle();
      expect(text()).toContain('Usar a Lista');
      expect(text()).toContain('1 para pegar');
    });
  });

  describe('main actions', () => {
    it('starts from scratch without bringing anything from the list', async () => {
      await mount();
      button('Começar do Zero').click();
      await settle();

      expect(openPurchase(store.snapshot())!.fromList).toBe(false);
      expect(marketRows(store.snapshot(), openPurchase(store.snapshot())!)).toEqual([]);
      expect(text()).toContain('Carrinho Vazio');
    });

    it('brings what the list needs into the purchase', async () => {
      await mount();
      button('Usar a Lista').click();
      await settle();

      const purchase = openPurchase(store.snapshot())!;
      expect(purchase.fromList).toBe(true);
      const rows = marketRows(store.snapshot(), purchase);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        product: { name: 'Leite' },
        quantity: 2,
        picked: false,
      });
      expect(text()).toContain('Leite');
    });

    it('the field puts item, quantity and price at once, already picked, with the total in sight', async () => {
      await mount();
      button('Começar do Zero').click();
      await settle();

      await typeInput('input[name="entry"]', 'arroz 2x 12,90');
      expect(el.querySelector('.preview')?.textContent).toContain('total R$');
      expect(el.querySelector('.preview')?.textContent).toContain('25,80');

      await submit('form.ui-action-bar');

      const purchase = openPurchase(store.snapshot())!;
      const rice = marketRows(store.snapshot(), purchase).find(
        (row) => row.product.name === 'Arroz',
      )!;
      expect(rice).toMatchObject({ quantity: 2, unitPrice: 12.9, picked: true });
      expect(text()).toContain('No Carrinho');
      expect(text()).toContain('R$ 25,80');
    });

    it('tapping the row picks it back and forth between the aisles and the cart', async () => {
      await mount();
      button('Usar a Lista').click();
      await settle();

      expect(el.querySelectorAll('.cart li')).toHaveLength(0);
      expect(el.querySelectorAll('button.pick')).toHaveLength(1);

      el.querySelector<HTMLButtonElement>('button.pick')!.click();
      await settle();
      expect(el.querySelectorAll('.cart li')).toHaveLength(1);

      el.querySelector<HTMLButtonElement>('button.pick')!.click();
      await settle();
      expect(el.querySelectorAll('.cart li')).toHaveLength(0);
    });

    it('the price opens the sheet and is saved on the line', async () => {
      await mount();
      button('Começar do Zero').click();
      await settle();
      await typeInput('input[name="entry"]', 'arroz 12,90');
      await submit('form.ui-action-bar');

      el.querySelector<HTMLButtonElement>('button.price')!.click();
      await settle();
      const dialog = el.querySelector('dialog')!;
      expect(dialog.hasAttribute('open')).toBe(true);

      await typeInput('#shopping-sheet-price', '9,90');
      await submit('dialog form');
      await settle();

      const purchase = openPurchase(store.snapshot())!;
      const row = marketRows(store.snapshot(), purchase).find((r) => r.product.name === 'Arroz')!;
      expect(row.unitPrice).toBe(9.9);
      expect(text()).toContain('R$ 9,90');
    });

    it('the budget rejects what is not money and saves the right value', async () => {
      await mount();
      button('Começar do Zero').click();
      await settle();

      button('Definir Teto').click();
      await settle();
      expect(hasButton('Guardar')).toBe(true);

      await typeInput('form.budget-form input[aria-label="Teto"]', 'abc');
      await submit('form.budget-form');
      expect(text()).toContain('Digite um valor como 12,50.');

      await typeInput('form.budget-form input[aria-label="Teto"]', '12,50');
      await submit('form.budget-form');
      expect(text()).not.toContain('Digite um valor como 12,50.');
      expect(openPurchase(store.snapshot())!.budget).toBe(12.5);
      expect(bench.server.batches.flat().some((operation) => operation.startsWith('budget:'))).toBe(
        true,
      );
    });

    it('closes the purchase with the entered total and goes to the history', async () => {
      await mount();
      button('Começar do Zero').click();
      await settle();
      await typeInput('input[name="entry"]', 'arroz 12,90');
      await submit('form.ui-action-bar');

      button('Terminei').click();
      await settle();

      const router = TestBed.inject(Router);
      const navigate = vi.spyOn(router, 'navigateByUrl').mockResolvedValue(true);
      await typeInput('#shopping-store', 'Mercado da Esquina');
      await submit('form.finish');

      expect(navigate).toHaveBeenCalledWith('/compras/historico');
      expect(openPurchase(store.snapshot())).toBeUndefined();
    });

    it('offline, it says it keeps it to send later', async () => {
      bench.online = false;
      await mount();
      button('Começar do Zero').click();
      await settle();

      expect(text()).toContain('Guardado no aparelho. Vai quando o sinal voltar.');
      expect(openPurchase(store.snapshot())).not.toBeUndefined();

      bench.online = true;
      await store.sync();
      await settle();
      expect(text()).not.toContain('Guardado no aparelho. Vai quando o sinal voltar.');
    });
  });

  describe('the last price', () => {
    const PRODUCTS = 30;

    /** Uma compra fechada com 30 produtos e outra, aberta, com os mesmos, ainda sem preço. */
    async function bringPurchases(): Promise<void> {
      bench.server.put('purchase', 'past', {
        status: 'closed',
        store: 'Mercado A',
        closedAt: '2026-11-10T12:00:00+00:00',
        deleted: false,
      });
      bench.server.put('purchase', 'now', { status: 'open', fromList: false, deleted: false });
      for (let index = 0; index < PRODUCTS; index++) {
        const line = { productId: `p${index}`, quantity: 1, deleted: false };
        bench.server.put('product', `p${index}`, {
          name: `Produto ${index}`,
          section: '',
          deleted: false,
        });
        bench.server.put('purchaseItem', `past-${index}`, {
          ...line,
          purchaseId: 'past',
          unitPrice: 5.49,
          picked: true,
        });
        bench.server.put('purchaseItem', `now-${index}`, {
          ...line,
          purchaseId: 'now',
          unitPrice: null,
          picked: false,
        });
      }
      await store.sync();
      await store.settled();
    }

    const shown = (): number =>
      Array.from(el.querySelectorAll('.ui-row-sub')).filter((sub) =>
        /antes R\$\s5,49/.test(sub.textContent ?? ''),
      ).length;

    it('shows without a connection, from what the device already has', async () => {
      vi.spyOn(bench.server, 'lastPrice').mockRejectedValue(new Error('sem rede'));
      await bringPurchases();
      bench.server.fail = true;
      bench.online = false;
      storeValue.set(await bench.open());
      await mount();

      expect(shown()).toBe(PRODUCTS);
    });

    it('opens the market without a request per product', async () => {
      const lastPrice = vi.spyOn(bench.server, 'lastPrice');
      await bringPurchases();
      await mount();

      expect(shown()).toBe(PRODUCTS);
      expect(lastPrice).not.toHaveBeenCalled();
    });
  });
});
