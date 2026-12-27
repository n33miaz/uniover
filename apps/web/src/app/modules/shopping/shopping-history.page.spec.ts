import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { ShoppingActions } from './shopping-actions';
import { ShoppingBuyAgain } from './shopping-buy-again';
import { ShoppingHistoryPage } from './shopping-history.page';
import type { Product, Purchase, PurchaseItem, Snapshot } from './shopping-model';
import { ShoppingOpening } from './shopping-opening';
import { ShoppingSession } from './shopping-session';

const product = (id: string, name: string, unit: string | null = null): Product => ({
  id,
  name,
  section: '',
  unit,
  deleted: false,
});

const purchase = (id: string, fields: Partial<Purchase> = {}): Purchase => ({
  id,
  status: 'closed',
  store: `Loja ${id}`,
  totalPaid: 10,
  closedAt: '2020-11-12T12:00:00Z',
  deleted: false,
  ...fields,
});

const line = (
  id: string,
  purchaseId: string,
  productId: string,
  fields: Partial<PurchaseItem> = {},
): PurchaseItem => ({
  id,
  purchaseId,
  productId,
  quantity: 1,
  unitPrice: 4,
  promoNote: null,
  picked: true,
  deleted: false,
  ...fields,
});

const byId = <T extends { id: string }>(items: readonly T[]): ReadonlyMap<string, T> =>
  new Map(items.map((item) => [item.id, item]));

describe('ShoppingHistoryPage', () => {
  let fixture: ComponentFixture<ShoppingHistoryPage>;
  let el: HTMLElement;

  async function mount(
    data: { products?: Product[]; purchases?: Purchase[]; lines?: PurchaseItem[] } | null,
  ): Promise<void> {
    const snapshot: Snapshot = {
      products: byId(data?.products ?? []),
      listItems: new Map(),
      purchases: byId(data?.purchases ?? []),
      purchaseItems: byId(data?.lines ?? []),
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: ShoppingActions,
          useValue: { store: signal(data ? {} : null), snapshot: signal(snapshot) },
        },
        { provide: ShoppingSession, useValue: { failed: signal(false) } },
      ],
    });
    fixture = TestBed.createComponent(ShoppingHistoryPage);
    el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
  }

  const clean = (node: Element | null): string =>
    node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  const trips = (): HTMLButtonElement[] => Array.from(el.querySelectorAll('button.trip'));

  const expanded = (): (string | null)[] => trips().map((b) => b.getAttribute('aria-expanded'));

  const names = (): string[] => Array.from(el.querySelectorAll('.detail .name')).map(clean);

  async function click(index: number): Promise<void> {
    trips()[index].click();
    await fixture.whenStable();
  }

  it('waits with the history shape while the device list is not open', async () => {
    await mount(null);
    const opening = fixture.debugElement.query(By.directive(ShoppingOpening));
    expect((opening.componentInstance as ShoppingOpening).shape()).toBe('history');
    expect(el.querySelector('.empty')).toBeNull();
    expect(el.querySelector('.trip')).toBeNull();
  });

  it('with no closed purchase says so and links to the market', async () => {
    await mount({
      purchases: [purchase('open', { status: 'open' }), purchase('gone', { deleted: true })],
    });
    expect(clean(el.querySelector('.empty p'))).toBe('Nenhuma Compra Ainda');
    expect(el.querySelector('.empty a')?.getAttribute('href')).toBe('/compras/mercado');
    expect(el.querySelector('app-shopping-opening')).toBeNull();
    expect(trips()).toEqual([]);
  });

  it('lists each purchase with its store or the fallback title, the day and the total', async () => {
    await mount({
      purchases: [
        purchase('a', { store: 'Atacado', totalPaid: 12.5, closedAt: '2020-11-12T12:00:00Z' }),
        purchase('b', { store: '', totalPaid: null, closedAt: '2020-10-05T12:00:00Z' }),
        purchase('c', { store: null, totalPaid: undefined, closedAt: '2020-09-01T12:00:00Z' }),
      ],
    });
    expect(
      trips().map((trip) =>
        ['.ui-row-title', '.ui-row-sub', '.money'].map((s) => clean(trip.querySelector(s))),
      ),
    ).toEqual([
      ['Atacado', '12 de nov. de 2020', 'R$ 12,50'],
      ['Compra', '5 de out. de 2020', 'R$ 0,00'],
      ['Compra', '1 de set. de 2020', 'R$ 0,00'],
    ]);
    expect(expanded()).toEqual(['false', 'false', 'false']);
  });

  it('opens one purchase at a time, with only what was picked, and closes it again', async () => {
    await mount({
      products: [product('rice', 'Arroz'), product('beans', 'Feijão'), product('soap', 'Sabão')],
      purchases: [purchase('a'), purchase('b', { closedAt: '2020-10-05T12:00:00Z' })],
      lines: [
        line('1', 'a', 'rice'),
        line('2', 'a', 'beans', { picked: false }),
        line('3', 'b', 'soap'),
      ],
    });
    expect(names()).toEqual([]);

    await click(0);
    expect(expanded()).toEqual(['true', 'false']);
    expect(names()).toEqual(['Arroz']);

    await click(1);
    expect(expanded()).toEqual(['false', 'true']);
    await vi.waitFor(() => expect(names()).toEqual(['Sabão']));

    await click(1);
    expect(expanded()).toEqual(['false', 'false']);
    await vi.waitFor(() => expect(names()).toEqual([]));
  });

  it('says there are no items when nothing of the purchase was picked', async () => {
    await mount({
      products: [product('rice', 'Arroz')],
      purchases: [purchase('a')],
      lines: [line('1', 'a', 'rice', { picked: false })],
    });
    await click(0);
    expect(clean(el.querySelector('.lines .none'))).toBe('Sem itens guardados.');
    expect(names()).toEqual([]);
  });

  it('offers to put on the list only what was picked, inside the opened purchase', async () => {
    await mount({
      products: [product('rice', 'Arroz'), product('beans', 'Feijão')],
      purchases: [purchase('a'), purchase('b', { closedAt: '2020-10-05T12:00:00Z' })],
      lines: [
        line('1', 'a', 'rice'),
        line('2', 'a', 'beans', { picked: false }),
        line('3', 'b', 'beans', { picked: false }),
      ],
    });
    const offered = () =>
      fixture.debugElement
        .queryAll(By.directive(ShoppingBuyAgain))
        .map((found) =>
          (found.componentInstance as ShoppingBuyAgain).rows().map((row) => row.product.name),
        );
    expect(offered()).toEqual([]);

    await click(0);
    expect(offered()).toEqual([['Arroz']]);

    await click(1);
    await vi.waitFor(() => expect(offered()).toEqual([]));
  });

  it.each<[string, Partial<PurchaseItem>, string | null, string | null, string | null]>([
    ['one without unit', {}, null, null, 'R$ 4,00'],
    ['several', { quantity: 3 }, null, '3 × R$ 4,00', 'R$ 12,00'],
    ['one with a unit', {}, 'kg', '1 kg × R$ 4,00', 'R$ 4,00'],
    ['a fraction with a unit', { quantity: 1.5 }, 'kg', '1,5 kg × R$ 4,00', 'R$ 6,00'],
    ['several without price', { quantity: 2, unitPrice: null }, null, '2', null],
    ['a unit without price', { unitPrice: null }, 'kg', '1 kg', null],
    ['a promotion alone', { promoNote: 'leve 3 pague 2' }, null, 'leve 3 pague 2', 'R$ 4,00'],
    [
      'a promotion after the quantity',
      { quantity: 3, promoNote: 'leve 3 pague 2' },
      null,
      '3 × R$ 4,00 · leve 3 pague 2',
      'R$ 12,00',
    ],
    [
      'a promotion after the unit',
      { promoNote: 'oferta' },
      'kg',
      '1 kg × R$ 4,00 · oferta',
      'R$ 4,00',
    ],
  ])('describes a line: %s', async (_, fields, unit, subtitle, total) => {
    await mount({
      products: [product('rice', 'Arroz', unit)],
      purchases: [purchase('a')],
      lines: [line('1', 'a', 'rice', fields)],
    });
    await click(0);
    const detail = el.querySelector('.detail')!;
    const shown = (selector: string): string | null => {
      const node = detail.querySelector(selector);
      return node && clean(node);
    };
    expect(shown('.ui-row-sub')).toBe(subtitle);
    expect(shown('.money')).toBe(total);
  });
});
