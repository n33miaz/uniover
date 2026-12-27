import { computed, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { ShoppingActions } from './shopping-actions';
import { categorize } from './shopping-categories';
import { ShoppingListPage } from './shopping-list.page';
import { emptySnapshot, openPurchase, withEntity, type Product } from './shopping-model';

describe('ShoppingListPage', () => {
  const snapshot = signal(emptySnapshot());
  const actions = {
    store: signal({}),
    snapshot,
    purchase: computed(() => openPurchase(snapshot())),
    entryCategory: categorize,
    startPurchase: vi.fn<ShoppingActions['startPurchase']>(),
    addToList: vi.fn<ShoppingActions['addToList']>(),
    listVariant: vi.fn<ShoppingActions['listVariant']>(),
    dropFromList: vi.fn<ShoppingActions['dropFromList']>(),
    setCategory: vi.fn<ShoppingActions['setCategory']>(),
    setListQuantity: vi.fn<ShoppingActions['setListQuantity']>(),
  };
  let fixture: ComponentFixture<ShoppingListPage>;
  let el: HTMLElement;

  function put(name: string, quantity = 1, unit: string | null = null, needed = true): Product {
    const id = name.toLowerCase();
    const product: Product = { id, name, section: '', unit, deleted: false };
    const item = { id: `li-${id}`, productId: id, quantity, needed, deleted: false };
    snapshot.update((now) => withEntity(withEntity(now, 'product', product), 'listItem', item));
    return product;
  }

  beforeEach(() => {
    snapshot.set(emptySnapshot());
    vi.resetAllMocks();
    actions.addToList.mockImplementation(async (name, quantity) => put(name, quantity));
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: ShoppingActions, useValue: actions }],
    });
  });

  async function mount(): Promise<void> {
    fixture = TestBed.createComponent(ShoppingListPage);
    el = fixture.nativeElement as HTMLElement;
    await fixture.whenStable();
  }

  const clean = (node: Element | null): string =>
    node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

  const find = (selector: string, label: string): HTMLButtonElement | undefined =>
    Array.from(el.querySelectorAll<HTMLButtonElement>(selector)).find((candidate) =>
      clean(candidate).startsWith(label),
    );

  const field = (): HTMLInputElement => el.querySelector('input[name="product"]')!;

  const kinds = (): Element | null => el.querySelector('.chips[aria-label="Qual tipo?"]');

  async function click(selector: string, label = ''): Promise<void> {
    const found = find(selector, label);
    if (!found) throw new Error(`no button "${selector} ${label}"`);
    found.click();
    await fixture.whenStable();
  }

  async function type(text: string): Promise<void> {
    field().value = text;
    field().dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  async function add(text: string): Promise<void> {
    await type(text);
    el.querySelector('form.ui-action-bar')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
  }

  it('says the list is empty and does not offer to go to the market with it', async () => {
    await mount();
    expect(clean(el.querySelector('.empty'))).toBe('Lista Vazia');
    expect(find('button', 'Ir ao Mercado')).toBeUndefined();
    expect(field()).not.toBeNull();
  });

  it.each<[string, number, string | null, string]>([
    ['nothing for a single one', 1, null, ''],
    ['how many', 2, null, '2'],
    ['the unit, even of a single one', 1, 'kg', '1 kg'],
    ['a fraction', 1.5, 'kg', '1,5 kg'],
  ])('shows the quantity of an item: %s', async (_, quantity, unit, shown) => {
    put('Arroz', quantity, unit);
    await mount();
    expect(clean(el.querySelector('.item .ui-row-sub'))).toBe(shown);
  });

  describe('going to the market', () => {
    it('can be tried again when the purchase could not be opened', async () => {
      put('Arroz');
      await mount();
      const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
      actions.startPurchase.mockRejectedValueOnce(new Error('storage'));

      await expect(fixture.componentInstance['go']()).rejects.toThrow('storage');
      await fixture.whenStable();
      expect(navigate).not.toHaveBeenCalled();
      expect(find('button', 'Ir ao Mercado')!.disabled).toBe(false);

      await click('button', 'Ir ao Mercado');
      expect(actions.startPurchase).toHaveBeenLastCalledWith(true);
      expect(navigate).toHaveBeenCalledExactlyOnceWith('/compras/mercado');
    });
  });

  describe('the field', () => {
    it('ignores a blank text', async () => {
      await mount();
      await add('   ');
      expect(actions.addToList).not.toHaveBeenCalled();
      expect(field().value).toBe('');
    });

    it('adds a suggestion with one tap and clears what was typed', async () => {
      await mount();
      await type('arro');
      await click('.chip', 'Arroz');
      expect(actions.addToList).toHaveBeenCalledExactlyOnceWith('Arroz', undefined);
      expect(field().value).toBe('');
      expect(clean(el.querySelector('.item .ui-row-title'))).toBe('Arroz');
    });

    it('asks no kind when the item could not be added', async () => {
      put('Leite');
      await mount();
      actions.addToList.mockResolvedValueOnce(null);
      await add('leite');
      expect(kinds()).toBeNull();
    });
  });

  describe('the kinds of the item just added', () => {
    beforeEach(async () => {
      await mount();
      await add('Leite');
      expect(clean(kinds())).toContain('Leite:');
    });

    it('go away when skipped, and the item stays as it is', async () => {
      await click('.chip[aria-label="Deixar assim"]');
      expect(kinds()).toBeNull();
      expect(actions.listVariant).not.toHaveBeenCalled();
      expect(clean(el.querySelector('.item .ui-row-title'))).toBe('Leite');
    });

    it('do not come back with an item that was dropped and listed again', async () => {
      actions.dropFromList.mockImplementation(async (row) => {
        put(row.product.name, row.item.quantity, null, false);
      });
      await click('.have');
      expect(kinds()).toBeNull();

      put('Leite');
      await fixture.whenStable();
      expect(clean(el.querySelector('.item .ui-row-title'))).toBe('Leite');
      expect(kinds()).toBeNull();
    });
  });

  describe('the sheet of an item', () => {
    const sheet = (): HTMLDialogElement => el.querySelector('dialog')!;

    beforeEach(async () => {
      put('Leite', 2);
      await mount();
      await click('.open');
      expect(sheet().open).toBe(true);
    });

    const row = () =>
      expect.objectContaining({ product: expect.objectContaining({ name: 'Leite' }) });

    async function save(quantity?: string): Promise<void> {
      if (quantity !== undefined) {
        const input = sheet().querySelector<HTMLInputElement>('#shopping-sheet-quantity')!;
        input.value = quantity;
        input.dispatchEvent(new Event('input'));
      }
      sheet().querySelector('form')!.dispatchEvent(new Event('submit'));
      await fixture.whenStable();
    }

    it('saves a new quantity and closes', async () => {
      await save('3,5');
      expect(actions.setListQuantity).toHaveBeenCalledExactlyOnceWith(row(), 3.5);
      expect(sheet().open).toBe(false);
    });

    it('writes nothing when the quantity was not touched', async () => {
      await save();
      expect(actions.setListQuantity).not.toHaveBeenCalled();
      expect(sheet().open).toBe(false);
    });

    it('refuses a quantity that is not a number and stays open', async () => {
      await save('muito');
      expect(clean(sheet().querySelector('[role="alert"]'))).toContain('Digite uma quantidade');
      expect(actions.setListQuantity).not.toHaveBeenCalled();
      expect(sheet().open).toBe(true);
    });

    it('changes the category at once and stays open', async () => {
      await click('dialog .chip', 'Padaria');
      expect(actions.setCategory).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ name: 'Leite' }),
        'padaria',
      );
      expect(sheet().open).toBe(true);
    });

    it('changes the kind and closes', async () => {
      await click('dialog .chip', 'integral');
      expect(actions.listVariant).toHaveBeenCalledExactlyOnceWith(row(), 'integral');
      expect(sheet().open).toBe(false);
    });
  });
});
