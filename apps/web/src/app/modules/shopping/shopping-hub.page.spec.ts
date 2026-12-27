import { computed, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ShoppingActions } from './shopping-actions';
import { ShoppingHubPage } from './shopping-hub.page';
import {
  emptySnapshot,
  marketRows,
  openPurchase,
  withEntity,
  type Entity,
  type EntityType,
  type Purchase,
  type PurchaseItem,
  type Snapshot,
} from './shopping-model';
import { ShoppingSession } from './shopping-session';

const purchase = (id: string, fields: Partial<Purchase> = {}): [EntityType, Purchase] => [
  'purchase',
  {
    id,
    status: 'closed',
    totalPaid: 10,
    closedAt: '2020-11-12T12:00:00Z',
    deleted: false,
    ...fields,
  },
];

const line = (id: string, fields: Partial<PurchaseItem>): [EntityType, PurchaseItem] => [
  'purchaseItem',
  { id, purchaseId: 'now', productId: id, quantity: 1, picked: true, deleted: false, ...fields },
];

const product = (id: string): [EntityType, Entity] => [
  'product',
  { id, name: id, section: '', deleted: false },
];

const snapshotOf = (...entities: [EntityType, Entity][]): Snapshot =>
  entities.reduce((now, [type, entity]) => withEntity(now, type, entity), emptySnapshot());

describe('ShoppingHubPage', () => {
  const snapshot = signal(emptySnapshot());
  let fixture: ComponentFixture<ShoppingHubPage>;

  async function mount(...entities: [EntityType, Entity][]): Promise<void> {
    snapshot.set(snapshotOf(...entities));
    const open = computed(() => openPurchase(snapshot()));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ShoppingSession, useValue: { failed: signal(false) } },
        {
          provide: ShoppingActions,
          useValue: {
            store: signal({}),
            snapshot,
            purchase: open,
            rows: computed(() => {
              const now = open();
              return now ? marketRows(snapshot(), now) : [];
            }),
          },
        },
      ],
    });
    fixture = TestBed.createComponent(ShoppingHubPage);
    await fixture.whenStable();
  }

  /** The line under the title of one way in. */
  const subtitle = (path: string): string =>
    (fixture.nativeElement as HTMLElement)
      .querySelector(`a[href="/${path}"] :is(.sub, .ui-row-sub)`)!
      .textContent!.replace(/\s+/g, ' ')
      .trim();

  it('says the list is empty, and follows it when an item arrives', async () => {
    await mount();
    expect(subtitle('lista')).toBe('Vazia');

    snapshot.set(
      snapshotOf(product('rice'), [
        'listItem',
        { id: 'li', productId: 'rice', quantity: 4, needed: true, deleted: false },
      ]),
    );
    await fixture.whenStable();
    expect(subtitle('lista')).toBe('1 para comprar');
  });

  it('shows the open purchase with the total of what was picked and has a price', async () => {
    await mount(
      purchase('now', { status: 'open', closedAt: null, totalPaid: null }),
      ...['rice', 'beans', 'soap'].map(product),
      line('rice', { quantity: 2, unitPrice: 12.9 }),
      line('beans', { unitPrice: 8, picked: false }),
      line('soap', { unitPrice: null }),
    );
    expect(subtitle('mercado')).toBe('Aberta · R$ 25,80');
    expect(subtitle('historico')).toBe('Nenhuma compra ainda');
  });

  it('shows the day and the total of the latest closed purchase, not of a deleted one', async () => {
    await mount(
      purchase('old', { closedAt: '2020-09-01T12:00:00Z', totalPaid: 5 }),
      purchase('latest', { closedAt: '2020-11-12T12:00:00Z', totalPaid: 32.5 }),
      purchase('gone', { closedAt: '2020-12-01T12:00:00Z', deleted: true }),
    );
    expect(subtitle('historico')).toBe('12 de nov. de 2020 · R$ 32,50');
    expect(subtitle('mercado')).toBe('Nova compra');
  });

  it('shows zero for a closed purchase without a total', async () => {
    await mount(purchase('a', { totalPaid: null }));
    expect(subtitle('historico')).toBe('12 de nov. de 2020 · R$ 0,00');
  });
});
