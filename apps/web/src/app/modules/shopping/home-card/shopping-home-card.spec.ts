import { DestroyRef, inject, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ShoppingSession } from '../shopping-session';
import type { ShoppingStore } from '../shopping-store';
import { storeBench, type StoreBench } from '../shopping-test-kit';
import { ShoppingActions } from '../shopping-actions';
import { SHOPPING_CARD_SESSION, ShoppingHomeCard } from './shopping-home-card';

describe('ShoppingHomeCard', () => {
  let bench: StoreBench;
  let fixture: ComponentFixture<ShoppingHomeCard>;
  let el: HTMLElement;
  let store: ShoppingStore | null;
  const failed = signal(false);
  const retry = vi.fn();
  const opened = vi.fn();
  const closed = vi.fn();

  beforeEach(() => {
    bench = storeBench();
    store = null;
    failed.set(false);
    retry.mockReset();
    opened.mockReset();
    closed.mockReset();
  });
  afterEach(() => {
    fixture.destroy();
    bench.close();
  });

  async function put(...names: string[]) {
    for (const name of names) {
      await store!.enqueue('product', `p-${name}`, { name });
      await store!.enqueue('listItem', `l-${name}`, {
        productId: `p-${name}`,
        quantity: 1,
        needed: true,
      });
    }
    await store!.settled();
  }
  function mount() {
    TestBed.overrideProvider(SHOPPING_CARD_SESSION, {
      useValue: [
        {
          provide: ShoppingSession,
          useFactory: () => {
            opened();
            inject(DestroyRef).onDestroy(closed);
            return { store: signal(store), failed, retry };
          },
        },
        ShoppingActions,
      ],
    });
    fixture = TestBed.createComponent(ShoppingHomeCard);
    fixture.componentRef.setInput('current', true);
    el = fixture.nativeElement;
    document.body.append(el);
    fixture.detectChanges();
  }
  async function settle() {
    for (let round = 0; round < 8; round++) {
      await new Promise((resolve) => setTimeout(resolve));
      await store?.settled();
      fixture.detectChanges();
    }
  }
  const clean = (node?: Element | null) => node?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const text = (selector: string) => clean(el.querySelector(selector));
  const rows = () => [...el.querySelectorAll('.item')].map(clean);
  const field = () => el.querySelector('input')!;

  it('waits while the list opens, and says when it did not', async () => {
    mount();
    expect(el.querySelector('.ui-skeleton')).not.toBeNull();
    expect(el.querySelector('input')).toBeNull();
    failed.set(true);
    fixture.detectChanges();
    expect(text('.title')).toBe('Não foi possível abrir a lista neste aparelho.');
    el.querySelector('button')!.click();
    expect(retry).toHaveBeenCalledOnce();
  });

  it('shows how many items are left and the next three, in the order of the list', async () => {
    store = await bench.open();
    await put('Sabonete', 'Banana', 'Leite', 'Pão');
    mount();
    await settle();
    expect(text('.count')).toBe('4 para comprar');
    expect(rows()).toEqual(['Já Tenho: Banana', 'Já Tenho: Pão', 'Já Tenho: Leite']);
  });

  it('ticks one off, brings the next and keeps the focus in the list', async () => {
    store = await bench.open();
    await put('Sabonete', 'Banana', 'Leite', 'Pão');
    mount();
    await settle();
    const first = el.querySelector<HTMLButtonElement>('.item')!;
    first.focus();
    first.click();
    await settle();
    expect(text('.count')).toBe('3 para comprar');
    expect(rows()).toEqual(['Já Tenho: Pão', 'Já Tenho: Leite', 'Já Tenho: Sabonete']);
    expect(document.activeElement).toBe(el.querySelector('.item'));
    expect(text('[role="status"]')).toBe('Banana saiu da lista');
    expect(bench.server.rowsOf('listItem').find(({ id }) => id === 'l-Banana')?.payload).toEqual(
      expect.objectContaining({ needed: false }),
    );
  });

  it('adds what was typed, with its quantity, and keeps the field for the next', async () => {
    store = await bench.open();
    await store.sync();
    mount();
    await settle();
    expect(text('.title')).toBe('Lista Vazia');
    field().value = '2 leite';
    field().focus();
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
    expect(rows()).toEqual(['Já Tenho: Leite 2']);
    expect(text('.count')).toBe('1 para comprar');
    expect(field().value).toBe('');
    expect(document.activeElement).toBe(field());
  });

  it('works without a signal and says so', async () => {
    store = await bench.open();
    await put('Banana', 'Leite');
    bench.online = false;
    await store.sync();
    mount();
    await settle();
    expect(text('.count')).toBe('2 para comprar · Sem sinal');
    el.querySelector<HTMLButtonElement>('.item')!.click();
    await settle();
    expect(rows()).toEqual(['Já Tenho: Leite']);
  });

  it('has the session of the module only while its card is the one in front', async () => {
    store = await bench.open();
    await put('Banana', 'Leite');
    mount();
    await settle();
    expect(opened).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('current', false);
    await settle();
    expect(closed).toHaveBeenCalledTimes(1);
    // The card stays drawn with what it last had.
    expect(text('.count')).toBe('2 para comprar');
    fixture.componentRef.setInput('current', true);
    await settle();
    expect(opened).toHaveBeenCalledTimes(2);
    expect(closed).toHaveBeenCalledTimes(1);
    expect(rows()).toHaveLength(2);
  });

  it('does not say that a list it never read is empty', async () => {
    bench.online = false;
    store = await bench.open();
    await store.sync();
    mount();
    await settle();
    expect(el.textContent).not.toContain('Lista Vazia');
    expect(text('.title')).toBe('Sem sinal');
    expect(field()).not.toBeNull();
  });

  it('does not call empty a list that waits for the session to be confirmed', async () => {
    bench.canSend = false;
    store = await bench.open();
    await store.sync();
    mount();
    await settle();
    expect(el.textContent).not.toContain('Lista Vazia');
    bench.canSend = true;
    await store.sync();
    await settle();
    expect(text('.title')).toBe('Lista Vazia');
  });

  it('does not call empty a list that only had what was typed without a signal', async () => {
    bench.online = false;
    store = await bench.open();
    await put('Banana');
    mount();
    await settle();
    el.querySelector<HTMLButtonElement>('.item')!.click();
    await settle();
    expect(el.textContent).not.toContain('Lista Vazia');
    expect(text('.title')).toBe('Sem sinal');
  });

  it('keeps the arrows of the keyboard in the field', async () => {
    store = await bench.open();
    mount();
    await settle();
    const heard = vi.fn();
    document.addEventListener('keydown', heard);
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    document.removeEventListener('keydown', heard);
    expect(heard).not.toHaveBeenCalled();
  });
});
