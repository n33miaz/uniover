import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ShoppingListSwitch } from './shopping-list-switch';
import { ShoppingPeopleApi, type ShoppingListChoice } from './shopping-people-api';
import { ShoppingSession } from './shopping-session';

describe('ShoppingListSwitch', () => {
  let fixture: ComponentFixture<ShoppingListSwitch>;
  let el: HTMLElement;
  let calls: string[];
  let pending: number;
  let lists: ShoppingListChoice[];
  let openFails: boolean;

  async function settle(): Promise<void> {
    for (let round = 0; round < 3; round++) {
      await fixture.whenStable();
      fixture.detectChanges();
      await Promise.resolve();
    }
  }

  async function render(): Promise<void> {
    const store = {
      sync: async () => void calls.push('sync'),
      settled: async () => undefined,
      pendingCount: () => pending,
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: ShoppingSession, useValue: { store: signal(store) } },
        {
          provide: ShoppingPeopleApi,
          useValue: {
            lists: async () => lists,
            openList: async (holderId: string | null) => {
              if (openFails) throw new Error('offline');
              calls.push(`open ${holderId}`);
              lists = lists.map((list) => ({ ...list, open: list.holderId === holderId }));
            },
          },
        },
      ],
    });
    fixture = TestBed.createComponent(ShoppingListSwitch);
    el = fixture.nativeElement as HTMLElement;
    await settle();
  }

  const buttons = (): HTMLButtonElement[] => Array.from(el.querySelectorAll('button'));
  const words = (node: Element): string => node.textContent!.replace(/\s+/g, ' ').trim();

  beforeEach(() => {
    calls = [];
    pending = 0;
    openFails = false;
    lists = [
      { holderId: 'ana', name: 'Ana', open: true },
      { holderId: null, name: '', open: false },
    ];
  });

  it('is not there when there is nothing to choose', async () => {
    lists = [];
    await render();
    expect(buttons()).toEqual([]);
  });

  it('takes no space of its own in the column of the page', async () => {
    lists = [];
    await render();
    expect(getComputedStyle(el).display).toBe('contents');
  });

  it('sends what waits, opens the own list and reads it', async () => {
    await render();
    expect(buttons().map(words)).toEqual(['Lista de Ana', 'Minha Lista']);
    expect(buttons().map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);

    buttons()[1].click();
    await settle();

    expect(calls).toEqual(['sync', 'open null', 'sync']);
    expect(buttons().map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
  });

  it('stays on the list while a change of it waits to be sent', async () => {
    pending = 1;
    await render();
    buttons()[1].click();
    await settle();

    expect(calls).toEqual(['sync']);
    expect(words(el.querySelector('[role="alert"]')!)).toContain('esperando envio');
  });

  it('says when the other list could not be opened', async () => {
    openFails = true;
    await render();
    buttons()[1].click();
    await settle();

    expect(words(el.querySelector('[role="alert"]')!)).toContain('Não deu para trocar');
  });
});
