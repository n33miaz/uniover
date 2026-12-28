import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { ShoppingDb } from './shopping-db';
import type { Change, PendingOperation } from './shopping-model';
import { ShoppingStore, type ChangesPage, type OperationResult } from './shopping-store';

const CHANGED = 'https://uniover.test/problems/shopping-membership-changed';

/** A server with more than one list for the account: it takes only what was made for the one that is open. */
class ListsServer {
  open = 'own';
  /** A list of the account takes what names it also while another one is open. */
  readonly owned = new Set<string>();
  /** The answer to the next send is lost, before anything is applied. */
  dropSend = false;
  readonly feeds: Record<string, Change[]> = { own: [], family: [] };
  readonly sent: (string | undefined)[] = [];

  async send(operations: readonly PendingOperation[]): Promise<readonly OperationResult[]> {
    if (this.dropSend) throw new Error('sem rede');
    return operations.map((operation) => {
      this.sent.push(operation.groupId);
      const group = operation.groupId!;
      if (group !== this.open && !this.owned.has(group)) {
        return { operationId: operation.id, status: 409, type: CHANGED };
      }
      this.put(group, operation.entityId, operation.body);
      return { operationId: operation.id, status: 200, entityId: operation.entityId };
    });
  }

  async changes(after: number): Promise<ChangesPage> {
    const items = this.feeds[this.open].filter((change) => change.sequence > after);
    return {
      groupId: this.open,
      items,
      nextCursor: items.at(-1)?.sequence ?? after,
      hasMore: false,
    };
  }

  put(group: string, entityId: string, payload: Readonly<Record<string, unknown>>): void {
    const feed = this.feeds[group];
    feed.push({ sequence: feed.length + 1, entityType: 'product', entityId, payload });
  }

  names(group: string): unknown[] {
    return this.feeds[group].map((change) => (change.payload as { name: string }).name);
  }
}

describe('ShoppingStore with more than one list', () => {
  let server: ListsServer;
  let online: boolean;
  let db: ShoppingDb;
  let store: ShoppingStore;
  let indexedDB: IDBFactory;
  let ids: number;

  const named = (name: string) => ({ name, section: '' });
  const shown = () => [...store.snapshot().products.values()].map((product) => product.name);

  async function open(): Promise<void> {
    db = new ShoppingDb('uniover-shopping-test', { indexedDB, IDBKeyRange: FakeIDBKeyRange });
    store = new ShoppingStore(db, server, {
      online: () => online,
      canSend: () => true,
      now: () => 1_700_000_000_000,
      newId: () => `op-${++ids}`,
    });
    await store.load();
  }

  beforeEach(async () => {
    server = new ListsServer();
    server.put('own', 'beans', named('Feijão'));
    server.put('family', 'rice', named('Arroz'));
    online = true;
    indexedDB = new FakeIDBFactory();
    ids = 0;
    await open();
    await store.sync();
  });

  afterEach(() => store.close());

  it('a write made offline for one list never lands in the other, and says it was refused', async () => {
    online = false;
    await store.enqueue('product', 'milk', named('Leite'));
    await store.settled();

    server.open = 'family';
    online = true;
    await store.sync();

    expect(server.sent).toEqual(['own']);
    expect(server.names('family')).toEqual(['Arroz']);
    expect(shown()).toEqual(['Arroz']);
    expect(store.notice()).toBe('refused');
    expect(store.pendingCount()).toBe(0);
  });

  it('a write the server takes for a list that is not open is not drawn over the open one', async () => {
    server.owned.add('own');
    online = false;
    await store.enqueue('product', 'milk', named('Leite'));
    await store.settled();
    server.open = 'family';
    // This device reads the received list while the write still waits.
    server.dropSend = true;
    online = true;
    store.close();
    db = new ShoppingDb('uniover-shopping-test', { indexedDB, IDBKeyRange: FakeIDBKeyRange });
    store = new ShoppingStore(db, server, {
      online: () => true,
      canSend: () => true,
      now: () => 1_700_000_000_000,
      newId: () => `op-${++ids}`,
      lock: async () => ({ ran: false }),
    });
    await store.load();
    await store.sync();
    expect(shown()).toEqual(['Arroz']);

    server.dropSend = false;
    store.close();
    await open();
    await store.sync();

    expect(server.names('own')).toEqual(['Feijão', 'Leite']);
    expect(shown()).toEqual(['Arroz']);
    expect(store.pendingCount()).toBe(0);
  });

  it('what still waits for one list is not drawn over the other', async () => {
    server.dropSend = true;
    await store.enqueue('product', 'milk', named('Leite'));
    await store.settled();
    expect(shown()).toEqual(['Feijão', 'Leite']);

    // Another tab is the one that sends: here only the list is read.
    server.open = 'family';
    store.close();
    db = new ShoppingDb('uniover-shopping-test', { indexedDB, IDBKeyRange: FakeIDBKeyRange });
    store = new ShoppingStore(db, server, {
      online: () => true,
      canSend: () => true,
      now: () => 1_700_000_000_000,
      newId: () => `op-${++ids}`,
      lock: async () => ({ ran: false }),
    });
    await store.load();
    await store.sync();

    expect(shown()).toEqual(['Arroz']);
    expect(store.pendingCount()).toBe(1);
  });

  it('the end of the access opens the own list again at the next synchronization', async () => {
    server.open = 'family';
    await store.sync();
    await store.enqueue('product', 'milk', named('Leite'));
    await store.settled();
    expect(server.names('family')).toEqual(['Arroz', 'Leite']);

    server.open = 'own';
    await store.sync();

    expect(shown()).toEqual(['Feijão']);
  });

  it('what was queued before writes named their list belongs to the list the device had', async () => {
    online = false;
    await db.operations.add({
      id: 'old',
      kind: 'product',
      entityId: 'milk',
      body: named('Leite'),
      createdAt: 1,
    });
    store.close();
    await open();

    server.open = 'family';
    online = true;
    await store.sync();

    expect(server.sent).toEqual(['own']);
    expect(server.names('family')).toEqual(['Arroz']);
  });

  it('the first write of a device that never read a list waits to know which one is open', async () => {
    store.close();
    indexedDB = new FakeIDBFactory();
    server.open = 'family';
    online = false;
    await open();
    await store.enqueue('product', 'milk', named('Leite'));

    online = true;
    await store.sync();

    expect(server.sent).toEqual(['family']);
    expect(server.names('family')).toEqual(['Arroz', 'Leite']);
  });
});
