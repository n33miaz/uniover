import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { signal, type WritableSignal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import { ResumeGrace } from '../../../core/connectivity/resume-grace';
import { AccountScope } from '../../../core/session/account-scope';
import { SHOPPING_DB_FACTORY, ShoppingDb } from '../shopping-db';
import { storeBench, type StoreBench } from '../shopping-test-kit';
import { ShoppingHomeCard } from './shopping-home-card';

/** The card with the session of the module and real databases: a closed one refuses the write. */
describe('ShoppingHomeCard, what the person writes', () => {
  let bench: StoreBench;
  let account: WritableSignal<string | null>;
  let opened: ShoppingDb[];
  let fixture: ComponentFixture<ShoppingHomeCard>;
  let el: HTMLElement;

  const dbOf = (id: string) => new ShoppingDb(`writes-${id}`, bench.idb);
  const field = () => el.querySelector('input')!;
  const said = () => el.querySelector('[role="status"]')!.textContent;

  async function settle() {
    for (let round = 0; round < 12; round++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  }
  function add(text: string) {
    field().value = text;
    field().dispatchEvent(new Event('input'));
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  }
  function bring(current: boolean) {
    fixture.componentRef.setInput('current', current);
    fixture.detectChanges();
  }
  /** What is in the queue of an account, read from outside. */
  async function queued(id: string) {
    const db = dbOf(id);
    const operations = await db.operations.orderBy('seq').toArray();
    db.close();
    return operations.map(({ kind, body }) => [kind, body['name'] ?? body['needed']]);
  }
  const WAYS: [string, () => void][] = [
    ['another card comes', () => bring(false)],
    ['the card is destroyed', () => fixture.destroy()],
    [
      'the account changes',
      () => {
        account.set('b');
        TestBed.tick();
        fixture.detectChanges();
      },
    ],
  ];

  beforeEach(async () => {
    bench = storeBench();
    account = signal<string | null>('a');
    opened = [];
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: AccountScope,
          useValue: { id: account, sessionAccount: signal(null), isSessionOf: () => true },
        },
        { provide: ConnectivityService, useValue: { online: signal(false) } },
        {
          provide: ResumeGrace,
          useValue: {
            subscribe: () => () => undefined,
            active: () => false,
            afterEnd: () => () => undefined,
          },
        },
        {
          provide: SHOPPING_DB_FACTORY,
          useValue: (id: string) => {
            const db = dbOf(id);
            opened.push(db);
            return db;
          },
        },
      ],
    });
    fixture = TestBed.createComponent(ShoppingHomeCard);
    el = fixture.nativeElement;
    bring(true);
    await settle();
  });
  afterEach(() => {
    fixture.destroy();
    for (const db of opened) db.close();
  });

  it.each(WAYS)('keeps the item that was being added when %s', async (_, leave) => {
    add('Leite');
    leave();
    await settle();
    expect(await queued('a')).toEqual([
      ['product', 'Leite'],
      ['listItem', true],
    ]);
    expect(await queued('b')).toEqual([]);
    // The database of the card that left is closed in the end.
    expect(opened[0].isOpen()).toBe(false);
  });

  it.each(WAYS)('keeps the item that was being taken off when %s', async (_, leave) => {
    add('Leite');
    await settle();
    const dropping = fixture.componentInstance['drop'](fixture.componentInstance['rows']()[0]);
    leave();
    await expect(dropping).resolves.toBeUndefined();
    expect((await queued('a')).at(-1)).toEqual(['listItem', false]);
  });

  const names = () => [...el.querySelectorAll('.item .name')].map((node) => node.textContent);
  /** Holds the next write of the database that is open now, until the returned function is called. */
  function holdWrite() {
    const table = opened[0].operations;
    const write = table.add.bind(table);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(table, 'add').mockImplementationOnce(((operation: Parameters<typeof write>[0]) =>
      held.then(() => write(operation))) as never);
    return release;
  }

  it('shows the item whose write ends after the card came back', async () => {
    const release = holdWrite();
    add('Leite');
    bring(false);
    bring(true);
    await settle();
    expect(names()).toEqual([]);
    release();
    await settle();
    expect(names()).toEqual(['Leite']);
  });

  it('takes off the item whose write ends after the card came back', async () => {
    add('Leite');
    await settle();
    const release = holdWrite();
    el.querySelector<HTMLButtonElement>('.item')!.click();
    bring(false);
    bring(true);
    await settle();
    expect(names()).toEqual(['Leite']);
    release();
    await settle();
    expect(names()).toEqual([]);
  });

  it('gives back what was typed when the device does not keep it', async () => {
    vi.spyOn(opened[0].operations, 'add').mockRejectedValueOnce(new Error('QuotaExceededError'));
    add('2 leite');
    expect(field().value).toBe('');
    await settle();
    expect(field().value).toBe('2 leite');
    expect(said()).toBe('');
    expect(await queued('a')).toEqual([]);
  });

  it('gives it back to the field of the card that left and came back', async () => {
    let refuse!: (error: Error) => void;
    vi.spyOn(opened[0].operations, 'add').mockReturnValueOnce(
      new Promise((_, reject) => (refuse = reject)) as never,
    );
    add('leite');
    bring(false);
    bring(true);
    await settle();
    refuse(new Error('QuotaExceededError'));
    await settle();
    expect(field().value).toBe('leite');
  });

  it('does not read the last touch of one account to the next', async () => {
    add('Leite');
    await settle();
    expect(said()).toContain('Leite');
    account.set('b');
    await settle();
    expect(said()).toBe('');
  });

  it('keeps what was typed and not sent for the same account only', async () => {
    field().value = 'pão';
    field().dispatchEvent(new Event('input'));
    bring(false);
    bring(true);
    await settle();
    expect(field().value).toBe('pão');
    account.set('b');
    await settle();
    expect(field().value).toBe('');
  });
});
