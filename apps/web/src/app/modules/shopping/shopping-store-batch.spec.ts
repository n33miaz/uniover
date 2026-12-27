import { HttpErrorResponse } from '@angular/common/http';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { networkProblem } from '../../core/auth/api-problem';
import { ShoppingDb } from './shopping-db';
import { listSections, type PendingOperation } from './shopping-model';
import {
  BATCH_SIZE,
  ShoppingStore,
  type ChangesPage,
  type OperationResult,
  type ShoppingTransport,
} from './shopping-store';

const MINUTE = 60_000;

/**
 * Um servidor que, como o de verdade, recusa o pedido inteiro quando uma operação dele não é válida (`malformed`) e
 * responde 500 ao pedido inteiro enquanto levar uma operação que o derruba (`broken`). `failing` responde 500 só para
 * aquela operação. Guarda cada pedido e o que aplicou, na ordem.
 */
class StrictServer implements ShoppingTransport {
  readonly requests: string[][] = [];
  readonly applied: string[] = [];
  changesCalls = 0;
  malformed = new Set<string>();
  refusal = 400;
  broken = new Set<string>();
  failing = new Set<string>();
  down = false;
  /** Chamado a cada envio, antes da resposta (o teste muda o mundo no meio de um envio). */
  during: (() => void) | null = null;
  private readonly done = new Set<string>();
  private readonly known = new Set<string>();

  async send(operations: readonly PendingOperation[]): Promise<readonly OperationResult[]> {
    if (this.down) throw networkProblem();
    this.requests.push(operations.map((operation) => operation.entityId));
    this.during?.();
    if (operations.some((operation) => this.malformed.has(operation.entityId))) {
      throw new HttpErrorResponse({ status: this.refusal });
    }
    if (operations.some((operation) => this.broken.has(operation.entityId))) {
      throw new HttpErrorResponse({ status: 500 });
    }
    return operations.map((operation) => {
      if (this.failing.has(operation.entityId)) return { operationId: operation.id, status: 500 };
      const productId = operation.body['productId'];
      if (typeof productId === 'string' && !this.known.has(productId)) {
        return { operationId: operation.id, status: 404 };
      }
      if (!this.done.has(operation.id)) {
        this.done.add(operation.id);
        this.known.add(operation.entityId);
        this.applied.push(operation.entityId);
      }
      return { operationId: operation.id, status: 200 };
    });
  }

  async changes(after: number): Promise<ChangesPage> {
    if (this.down) throw networkProblem();
    this.changesCalls++;
    return { groupId: 'group-1', items: [], nextCursor: after, hasMore: false };
  }
}

describe('ShoppingStore: a batch the server does not take', () => {
  let server: StrictServer;
  let online: boolean;
  let canSend: boolean;
  let clock: number;
  let ids: number;
  const stores: ShoppingStore[] = [];

  let db: ShoppingDb;

  async function open(): Promise<ShoppingStore> {
    db = new ShoppingDb('uniover-shopping-batch-test', {
      indexedDB: new FakeIDBFactory(),
      IDBKeyRange: FakeIDBKeyRange,
    });
    // A device that already knows its group: the first write of all asks for it before leaving.
    await db.meta.put({ key: 'groupId', value: 'group-1' });
    const store = new ShoppingStore(db, server, {
      online: () => online,
      canSend: () => canSend,
      now: () => clock,
      newId: () => `op-${String(++ids).padStart(4, '0')}`,
    });
    stores.push(store);
    await store.load();
    return store;
  }

  const range = (count: number): string[] => Array.from({ length: count }, (_, i) => `p${i}`);

  /** `count` produtos gravados sem sinal, na ordem. */
  async function written(count: number): Promise<ShoppingStore> {
    online = false;
    const store = await open();
    for (const id of range(count)) await store.enqueue('product', id, { name: id, section: '' });
    online = true;
    return store;
  }

  async function syncAt(store: ShoppingStore, minutes: number): Promise<void> {
    clock += minutes * MINUTE;
    await store.sync();
    await store.settled();
  }

  const names = (store: ShoppingStore): string[] =>
    listSections(store.snapshot())
      .flatMap((section) => section.rows)
      .map((row) => row.product.name);

  beforeEach(() => {
    server = new StrictServer();
    online = true;
    canSend = true;
    clock = 1_700_000_000_000;
    ids = 0;
  });

  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  it.each([400, 413, 422])(
    'one malformed operation in the middle of 50 (%i): the other 49 arrive in order and it is shown as refused',
    async (status) => {
      server.refusal = status;
      server.malformed = new Set(['p25']);
      const store = await written(BATCH_SIZE);

      await store.sync();
      await store.settled();

      expect(server.applied).toEqual(range(BATCH_SIZE).filter((id) => id !== 'p25'));
      expect(store.notice()).toBe('refused');
      expect(store.pendingCount()).toBe(0);
      expect(names(store)).not.toContain('p25');
      expect(store.state()).toBe('synced');
      // Medida: pedidos para isolar uma operação ruim num lote de 50 (o primeiro, o lote inteiro, conta).
      expect(server.requests).toHaveLength(13);
    },
  );

  it('two malformed operations: both are refused, the 48 others arrive in order', async () => {
    server.malformed = new Set(['p3', 'p41']);
    const store = await written(BATCH_SIZE);

    await store.sync();
    await store.settled();

    expect(server.applied).toEqual(range(BATCH_SIZE).filter((id) => id !== 'p3' && id !== 'p41'));
    expect(store.notice()).toBe('refused');
    expect(store.pendingCount()).toBe(0);
  });

  it('what depends on a refused creation is not sent as if it had worked', async () => {
    server.malformed = new Set(['p1']);
    online = false;
    const store = await open();
    await store.enqueue('product', 'p0', { name: 'p0', section: '' });
    await store.enqueue('product', 'p1', { name: 'p1', section: '' });
    await store.enqueue('listItem', 'li-p1', { productId: 'p1', quantity: 1, needed: true });
    await store.enqueue('product', 'p1', { name: 'p1 renamed', section: '' });
    await store.enqueue('product', 'p2', { name: 'p2', section: '' });
    online = true;

    await store.sync();
    await store.settled();

    expect(server.applied).toEqual(['p0', 'p2']);
    // Depois do pedido em que p1 foi sozinho (e recusado), nada do que depende dele sai.
    const alone = server.requests.findIndex((request) => request.join() === 'p1');
    expect(alone).toBeGreaterThan(0);
    expect(server.requests.slice(alone + 1)).toEqual([['p2']]);
    expect(store.notice()).toBe('refused');
    expect(store.pendingCount()).toBe(0);
  });

  it('a 500 that never ends holds the queue for a while, then only that operation is set aside', async () => {
    server.broken = new Set(['p25']);
    const store = await written(BATCH_SIZE);

    await syncAt(store, 0);
    for (let i = 0; i < 6; i++) await syncAt(store, 5);
    // Sete respostas em 30 minutos: nada saiu da fila e nada foi dado por recusado.
    expect(server.applied).toEqual([]);
    expect(store.pendingCount()).toBe(BATCH_SIZE);
    expect(store.notice()).toBeNull();
    expect(store.state()).toBe('attention');

    await syncAt(store, 5);

    expect(server.applied).toEqual(range(BATCH_SIZE).filter((id) => id !== 'p25'));
    expect(store.notice()).toBe('refused');
    expect(store.pendingCount()).toBe(0);
  });

  it('a 500 for the whole server sets aside one operation per limit, never the whole batch', async () => {
    server.broken = new Set(range(BATCH_SIZE));
    const store = await written(BATCH_SIZE);

    for (let i = 0; i < 8; i++) await syncAt(store, 5);

    expect(store.pendingCount()).toBe(BATCH_SIZE - 1);
    expect(server.applied).toEqual([]);
  });

  it('an operation answered with 500 alone does not hold the queue for ever', async () => {
    server.failing = new Set(['p3']);
    const store = await written(BATCH_SIZE + 10);

    await syncAt(store, 0);
    expect(store.pendingCount()).toBe(11);
    for (let i = 0; i < 7; i++) await syncAt(store, 5);

    expect(server.applied).toEqual(range(BATCH_SIZE + 10).filter((id) => id !== 'p3'));
    expect(store.notice()).toBe('refused');
    expect(store.pendingCount()).toBe(0);
  });

  it('counting a 500 does not write back an operation that another tab removed meanwhile', async () => {
    server.failing = new Set(['p0']);
    const store = await written(1);
    const send = server.send.bind(server);
    server.send = async (operations) => {
      await db.operations.clear();
      return send(operations);
    };

    await syncAt(store, 0);

    expect(await db.operations.count()).toBe(0);
    expect(store.pendingCount()).toBe(0);
  });

  it('a network failure loses nothing and refuses nothing, however long it lasts', async () => {
    server.down = true;
    const store = await written(BATCH_SIZE);

    for (let i = 0; i < 20; i++) await syncAt(store, 10);

    expect(store.pendingCount()).toBe(BATCH_SIZE);
    expect(store.notice()).toBeNull();
    expect(store.state()).toBe('attention');

    server.down = false;
    await syncAt(store, 1);
    expect(server.applied).toEqual(range(BATCH_SIZE));
    expect(store.notice()).toBeNull();
    expect(store.pendingCount()).toBe(0);
  });

  it('the account changes between two batches: nothing more leaves and the rest waits', async () => {
    const store = await written(BATCH_SIZE + 10);
    server.during = () => (canSend = false);

    await store.sync();
    await store.settled();

    expect(server.requests).toHaveLength(1);
    expect(server.changesCalls).toBe(0);
    expect(store.pendingCount()).toBe(10);
    expect(store.notice()).toBeNull();

    server.during = null;
    canSend = true;
    await syncAt(store, 1);
    expect(server.applied).toEqual(range(BATCH_SIZE + 10));
  });

  it('the store closes between two batches: nothing more leaves', async () => {
    const store = await written(BATCH_SIZE + 10);
    server.during = () => store.close();

    await store.sync();
    await store.settled();

    expect(server.requests).toHaveLength(1);
    expect(server.changesCalls).toBe(0);
  });
});
