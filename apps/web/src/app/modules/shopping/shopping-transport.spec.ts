import {
  HttpClient,
  HttpResponse,
  provideHttpClient,
  withInterceptors,
} from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
  type TestRequest,
} from '@angular/common/http/testing';
import { signal, type WritableSignal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { tap } from 'rxjs';
import { IDBFactory as FakeIDBFactory, IDBKeyRange as FakeIDBKeyRange } from 'fake-indexeddb';
import { problemOf } from '../../core/auth/api-problem';
import { authInterceptor } from '../../core/auth/auth.interceptor';
import { AuthService } from '../../core/auth/auth.service';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { ResumeGrace } from '../../core/connectivity/resume-grace';
import { AccountScope } from '../../core/session/account-scope';
import { SessionState } from '../../core/session/session-state';
import { QUIET_DROP_MS, RETRY_PAUSES_MS } from '../../core/status/quiet-drop';
import { SHOPPING_DB_FACTORY, ShoppingDb } from './shopping-db';
import {
  SHOPPING_REQUEST_TIMEOUT_MS,
  ShoppingSession,
  httpShoppingTransport,
} from './shopping-session';
import { BATCH_SIZE, ShoppingStore } from './shopping-store';

const isOperations = (url: string) => url.endsWith('/v1/shopping/operations');
const isChanges = (url: string) => url.includes('/v1/shopping/changes');
const ownToken = async (): Promise<string> => 'token-a';

describe('httpShoppingTransport', () => {
  let http: HttpTestingController;
  // Only a request dropped before its answer counts: the testing backend also flags a completed one as cancelled.
  let aborted: number;

  beforeEach(() => {
    // Só o relógio do prazo é falso: o banco do aparelho (fake-indexeddb) segue no relógio de verdade.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    aborted = 0;
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(
          withInterceptors([
            (request, next) => {
              let answered = false;
              return next(request).pipe(
                tap({
                  next: (event) => (answered ||= event instanceof HttpResponse),
                  unsubscribe: () => (aborted += answered ? 0 : 1),
                }),
              );
            },
          ]),
        ),
        provideHttpClientTesting(),
      ],
    });
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('a request left hanging is cancelled at the deadline and counts as no answer', async () => {
    const transport = httpShoppingTransport(TestBed.inject(HttpClient), ownToken);
    const sending = transport.send([]);
    const outcome = sending.then(
      () => null,
      (error: unknown) => error,
    );
    const request = await vi.waitFor(() =>
      http.expectOne((candidate) => isOperations(candidate.url)),
    );

    await vi.advanceTimersByTimeAsync(SHOPPING_REQUEST_TIMEOUT_MS - 100);
    expect(request.cancelled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);

    expect(request.cancelled).toBe(true);
    expect(aborted).toBe(1);
    expect(problemOf(await outcome)?.isNetwork).toBe(true);
  });

  it('each operation says the group it was made for', async () => {
    const transport = httpShoppingTransport(TestBed.inject(HttpClient), ownToken);
    const operation = {
      kind: 'product',
      entityId: 'milk',
      body: { name: 'Leite' },
      createdAt: 0,
    } as const;
    const sending = transport.send([
      { ...operation, id: 'op-1', groupId: 'group-1' },
      { ...operation, id: 'op-2' },
    ]);
    const request = await vi.waitFor(() =>
      http.expectOne((candidate) => isOperations(candidate.url)),
    );

    const sent = request.request.body as { operations: { groupId: string | null }[] };
    expect(sent.operations.map(({ groupId }) => groupId)).toEqual(['group-1', null]);
    request.flush([]);
    await sending;
  });

  it('a request answered early clears the deadline and is not aborted later', async () => {
    const transport = httpShoppingTransport(TestBed.inject(HttpClient), ownToken);
    const receiving = transport.changes(0);
    const request = await vi.waitFor(() => http.expectOne((candidate) => isChanges(candidate.url)));
    expect(vi.getTimerCount()).toBe(1);

    const page = { groupId: 'group-1', items: [], nextCursor: 0, hasMore: false };
    request.flush(page);

    await expect(receiving).resolves.toEqual(page);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(SHOPPING_REQUEST_TIMEOUT_MS * 2);
    expect(aborted).toBe(0);
  });

  it('a request rejected early clears the deadline and keeps the server error', async () => {
    const transport = httpShoppingTransport(TestBed.inject(HttpClient), ownToken);
    const outcome = transport.send([]).then(
      () => null,
      (error: unknown) => error,
    );
    const request = await vi.waitFor(() =>
      http.expectOne((candidate) => isOperations(candidate.url)),
    );
    expect(vi.getTimerCount()).toBe(1);

    request.flush(null, { status: 422, statusText: 'Unprocessable Entity' });

    expect(await outcome).toMatchObject({ status: 422 });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(SHOPPING_REQUEST_TIMEOUT_MS * 2);
    expect(aborted).toBe(0);
  });

  it('a hanging send does not leave the list stuck on "Salvando": it is freed and the next attempt sends', async () => {
    const db = new ShoppingDb('uniover-shopping-transport-test', {
      indexedDB: new FakeIDBFactory(),
      IDBKeyRange: FakeIDBKeyRange,
    });
    await db.meta.put({ key: 'groupId', value: 'group-1' });
    let ids = 0;
    const store = new ShoppingStore(
      db,
      httpShoppingTransport(TestBed.inject(HttpClient), ownToken),
      {
        online: () => true,
        canSend: () => true,
        now: () => 1_700_000_000_000,
        newId: () => `op-${++ids}`,
      },
    );
    await store.load();
    await store.enqueue('product', 'milk', { name: 'Leite', section: '' });

    const hanging = await vi.waitFor(() =>
      http.expectOne((candidate) => isOperations(candidate.url)),
    );
    expect(store.state()).toBe('pending');
    await vi.advanceTimersByTimeAsync(SHOPPING_REQUEST_TIMEOUT_MS);
    await store.settled();
    expect(hanging.cancelled).toBe(true);
    expect(store.state()).toBe('attention');
    expect(store.pendingCount()).toBe(1);

    // A tentativa seguinte (a pessoa tocou ou a rede voltou) sai e esvazia a fila.
    const again = store.sync();
    const send = await vi.waitFor(() => http.expectOne((candidate) => isOperations(candidate.url)));
    const body = send.request.body as { operations: { operationId: string }[] };
    send.flush(
      body.operations.map((operation) => ({ operationId: operation.operationId, status: 200 })),
    );
    const pull = await vi.waitFor(() => http.expectOne((candidate) => isChanges(candidate.url)));
    pull.flush({ groupId: 'group-1', items: [], nextCursor: 0, hasMore: false });
    await again;
    await store.settled();
    expect(store.pendingCount()).toBe(0);
    expect(store.state()).toBe('synced');
    store.close();
  });
});

describe('ShoppingSession: the token a write leaves with', () => {
  /** A conta que a sessão do navegador tem agora (outra aba pode trocá-la) e o token de cada conta. */
  let current: string;
  const tokens: Record<string, string> = { a: 'token-a', b: 'token-b' };

  function start(): {
    readonly session: ShoppingSession;
    readonly online: WritableSignal<boolean>;
  } {
    const online = signal(false);
    const indexedDB = new FakeIDBFactory();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        ShoppingSession,
        {
          provide: AccountScope,
          // O motor ainda acha que a sessão é de A: só o transporte pode barrar o token de B.
          useValue: { id: signal('a'), sessionAccount: signal('a'), isSessionOf: () => true },
        },
        {
          provide: SessionState,
          useValue: {
            status: () => 'authenticated',
            bearerOf: (id: string) => (id === current ? tokens[id] : null),
          },
        },
        {
          provide: AuthService,
          useValue: {
            accessToken: async () => tokens[current],
            renew: async () => 'renewed',
            authorized: <T>(call: (token: string) => Promise<T>) => call(tokens[current]),
          },
        },
        { provide: ConnectivityService, useValue: { online } },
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
          useValue: (id: string) =>
            new ShoppingDb(`uniover-shopping-${id}`, { indexedDB, IDBKeyRange: FakeIDBKeyRange }),
        },
      ],
    });
    const session = TestBed.inject(ShoppingSession);
    TestBed.tick();
    return { session, online };
  }

  beforeEach(() => {
    current = 'a';
  });

  it('the account changes between two batches: no request leaves with the token of the other account', async () => {
    const { session, online } = start();
    const http = TestBed.inject(HttpTestingController);
    const store = await vi.waitFor(() => session.store() ?? Promise.reject(new Error('aberto?')));
    await vi.waitFor(() => expect(store.ready()).toBe(true));
    for (let i = 0; i < BATCH_SIZE + 10; i++) {
      await store.enqueue('product', `p${i}`, { name: `p${i}`, section: '' });
    }

    online.set(true);
    TestBed.tick();
    // The first read says which group the writes of this device are for.
    const group = await vi.waitFor(() => http.expectOne((request) => isChanges(request.url)));
    group.flush({ groupId: 'group-1', items: [], nextCursor: 0, hasMore: false });
    const first = await vi.waitFor(() => http.expectOne((request) => isOperations(request.url)));
    expect(first.request.headers.get('Authorization')).toBe('Bearer token-a');
    // Outra aba entra na conta B enquanto o primeiro lote está no ar.
    current = 'b';
    const body = first.request.body as { operations: { operationId: string }[] };
    first.flush(body.operations.map(({ operationId }) => ({ operationId, status: 200 })));

    const later: TestRequest[] = [];
    await vi.waitFor(() => {
      later.push(...http.match(() => true));
      expect(later.length > 0 || store.state() !== 'pending').toBe(true);
    });
    expect(later.map((request) => request.request.headers.get('Authorization'))).toEqual([]);
    expect(store.pendingCount()).toBe(10);
    expect(store.state()).toBe('attention');
    TestBed.resetTestingModule();
  });

  describe('a send that fails with the browser online', () => {
    beforeEach(() => {
      // O banco do aparelho (fake-indexeddb) segue no relógio de verdade; `Date` anda junto com as pausas.
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
    });

    afterEach(() => {
      TestBed.resetTestingModule();
      vi.useRealTimers();
    });

    const nextSend = () =>
      vi.waitFor(() =>
        TestBed.inject(HttpTestingController).expectOne((request) => isOperations(request.url)),
      );

    async function answerPull() {
      const pull = await vi.waitFor(() =>
        TestBed.inject(HttpTestingController).expectOne((request) => isChanges(request.url)),
      );
      pull.flush({ groupId: 'group-1', items: [], nextCursor: 0, hasMore: false });
    }

    async function writeOnline() {
      const { session, online } = start();
      const store = await vi.waitFor(() => session.store() ?? Promise.reject(new Error('aberto?')));
      await store.settled();
      // A rede que volta já pede um envio: ele termina antes de a pessoa escrever, para só a falha explicar a repetição.
      online.set(true);
      TestBed.tick();
      await answerPull();
      await store.settled();
      await store.enqueue('product', 'milk', { name: 'Leite', section: '' });
      return { store, online };
    }

    async function refuse(store: ShoppingStore, request: TestRequest, status: number) {
      request.flush(null, { status, statusText: 'x' });
      await store.settled();
    }

    it('a 503 is sent again by itself after the first pause and ends synced', async () => {
      const { store } = await writeOnline();
      const http = TestBed.inject(HttpTestingController);
      await refuse(store, await nextSend(), 503);
      expect(store.state()).toBe('pending');
      expect(http.match(() => true)).toEqual([]);

      await vi.advanceTimersByTimeAsync(RETRY_PAUSES_MS[0]);
      const again = await nextSend();
      const body = again.request.body as { operations: { operationId: string }[] };
      again.flush(body.operations.map(({ operationId }) => ({ operationId, status: 200 })));
      await answerPull();
      await store.settled();

      expect(store.state()).toBe('synced');
      expect(store.pendingCount()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('asks for attention only when the drop outlasts the quiet time', async () => {
      const { store } = await writeOnline();
      const from = Date.now();
      let waited = 0;
      while (waited < QUIET_DROP_MS) {
        const request = await nextSend();
        await refuse(store, request, 503);
        waited = Date.now() - from;
        expect(store.state()).toBe(waited < QUIET_DROP_MS ? 'pending' : 'attention');
        await vi.advanceTimersToNextTimerAsync();
      }
      // A espera passou do limite, mas as tentativas seguem.
      await nextSend();
    });

    it('offline, the planned try does not leave and the screen says there is no signal', async () => {
      const { store, online } = await writeOnline();
      await refuse(store, await nextSend(), 503);
      online.set(false);
      await vi.advanceTimersByTimeAsync(RETRY_PAUSES_MS[0]);
      await store.settled();

      expect(TestBed.inject(HttpTestingController).match(() => true)).toEqual([]);
      expect(store.state()).toBe('offline');
      expect(vi.getTimerCount()).toBe(0);
    });

    it('closing the store cancels the planned try', async () => {
      const { store } = await writeOnline();
      await refuse(store, await nextSend(), 503);
      expect(vi.getTimerCount()).toBe(1);
      store.close();
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
