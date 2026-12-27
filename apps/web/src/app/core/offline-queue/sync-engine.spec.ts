import { Component, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthApi } from '../auth/auth-api';
import { AuthService } from '../auth/auth.service';
import { AUTO_REQUEST_MAX_AGE_MS, UnsavedWork } from '../pwa/unsaved-work';
import { SessionState } from '../session/session-state';
import { SendOutcome } from './classify-result';
import {
  FakeTransport,
  NEW_ITEM,
  TEST_ACCOUNT,
  createTestDb,
  deferred,
  networkError,
  ok,
  problem,
  setupQueue,
} from './queue-test-kit';
import { OfflineDb } from './offline-db';
import { syncLockName } from './queue-ports';
import { SERVER_ERROR_LIMITS, SyncEngine } from './sync-engine';
import { POLL_INTERVAL_MS } from './sync-engine-timers';

@Component({ template: '' })
class Blank {}

function setOnline(value: boolean) {
  vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(value);
}

async function listOf(db: OfflineDb) {
  return db.outbox.orderBy('createdAt').toArray();
}

describe('SyncEngine', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setOnline(true);
  });

  /** Primeira passagem (forçada) e o que ela pedir em seguida; devolve quando o motor para. */
  async function settle(kit: ReturnType<typeof setupQueue>) {
    await kit.engine().start();
    await kit.engine().drain();
  }

  it('sends one at a time, oldest first, each with its own Idempotency-Key and JSON content type', async () => {
    const kit = setupQueue();
    const ids = [
      await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 1 } }),
      await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 2 } }),
      await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 3 } }),
    ];
    await settle(kit);

    expect(kit.transport.keys).toEqual(ids);
    expect(kit.transport.requests.map((r) => r.body)).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(kit.transport.maxInFlight).toBe(1);
    expect(
      kit.transport.requests.every((r) => r.headers['Content-Type'] === 'application/json'),
    ).toBe(true);
    expect(kit.transport.requests.every((r) => r.method === 'POST' && r.url === NEW_ITEM.url)).toBe(
      true,
    );
    expect(await listOf(kit.db)).toEqual([]);
    expect(kit.queue().pendingCount()).toBe(0);
  });

  it('keeps the same Idempotency-Key in every attempt of the same item', async () => {
    const kit = setupQueue();
    kit.transport.script = [networkError(), ok(503), ok(201)];
    const id = await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    for (let i = 0; i < 2; i++) {
      kit.runtime.advance(5 * 60_000);
      await kit.engine().whenIdle();
    }

    expect(kit.transport.keys).toEqual([id, id, id]);
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('retries a 500 server error and delivers the item once on recovery', async () => {
    const kit = setupQueue();
    kit.transport.script = [ok(500), ok(201)];
    const id = await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    kit.runtime.advance(5 * 60_000);
    await kit.engine().whenIdle();

    expect(kit.transport.keys).toEqual([id, id]);
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('grows the backoff after each failure and waits before trying again', async () => {
    const kit = setupQueue();
    kit.transport.script = [networkError(), networkError(), networkError(), ok(201)];
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    expect(kit.transport.requests).toHaveLength(1);

    const waits: number[] = [];
    for (let i = 0; i < 3; i++) {
      const [row] = await listOf(kit.db);
      waits.push(row.nextAttemptAt - kit.runtime.now());
      // um segundo antes do prazo ainda não tenta
      kit.runtime.advance(waits[i] - 1_000);
      await kit.engine().whenIdle();
      expect(kit.transport.requests).toHaveLength(1 + i);
      kit.runtime.advance(1_000);
      await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(2 + i));
      await kit.engine().whenIdle();
    }

    expect(waits).toEqual([2_000, 4_000, 8_000]);
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('respects Retry-After on 429', async () => {
    const kit = setupQueue();
    kit.transport.script = [ok(429, { 'retry-after': '30' })];
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);

    const [row] = await listOf(kit.db);
    expect(row.status).toBe('pending');
    expect(row.nextAttemptAt - kit.runtime.now()).toBe(30_000);
    expect(row.lastError).toBe('rate-limited');
    expect(kit.queue().failedCount()).toBe(0);
  });

  it('retries a key that is still in progress on the server after a few seconds', async () => {
    const kit = setupQueue();
    kit.transport.script = [problem(409, 'idempotency-in-progress', { 'retry-after': '2' })];
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);

    kit.runtime.advance(3_000);
    await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(2));
    await kit.engine().whenIdle();
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('retries a server-waking response and delivers the item once on recovery', async () => {
    const kit = setupQueue();
    kit.transport.script = [ok(503, { 'x-render-routing': 'hibernate-wake' }), ok(201)];
    const id = await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    kit.runtime.advance(5 * 60_000);
    await kit.engine().whenIdle();

    expect(kit.transport.keys).toEqual([id, id]);
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('keeps the item on 401 without failing it, and does not skip ahead of it', async () => {
    const kit = setupQueue();
    kit.transport.fallback = ok(401);
    kit.pause();
    const first = await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 1 } });
    await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 2 } });
    kit.resume();
    await settle(kit);

    const rows = await listOf(kit.db);
    expect(rows.map((r) => r.status)).toEqual(['pending', 'pending']);
    expect(rows[0].id).toBe(first);
    expect(rows[0].lastError).toBe('unauthenticated');
    expect(kit.transport.requests).toHaveLength(1);
    expect(kit.queue().failedCount()).toBe(0);
    expect(kit.queue().pendingCount()).toBe(2);
  });

  it('marks a business refusal as failed, keeps it visible and does not block the others', async () => {
    const kit = setupQueue();
    kit.transport.script = [problem(422, 'validation-failed')];
    kit.pause();
    const bad = await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 1 } });
    await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 2 } });
    kit.resume();
    await settle(kit);

    const rows = await listOf(kit.db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: bad,
      status: 'failed',
      lastError: 'http-422:validation-failed',
    });
    expect(kit.transport.requests).toHaveLength(2);
    expect(kit.queue().failedCount()).toBe(1);
    expect(kit.queue().pendingCount()).toBe(0);

    // O usuário decide: reenviar leva o mesmo conteúdo de volta à fila.
    expect(await kit.queue().retry(bad)).toBe(true);
    await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(3));
    await kit.engine().whenIdle();
    expect(kit.transport.requests[2].body).toEqual({ n: 1 });
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('a manual retry of a refused item is sent under a new key', async () => {
    const kit = setupQueue();
    // Como o servidor: a recusa fica guardada na chave, e só uma chave nova chega a ser avaliada de novo.
    const refused = new Set<string>();
    let reasonGone = false;
    const answer = async () => {
      const key = kit.transport.keys.at(-1)!;
      if (!reasonGone) refused.add(key);
      return refused.has(key) ? problem(422, 'client-clock-ahead') : ok(200);
    };
    kit.transport.script = [answer, answer];
    const bad = await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    expect(kit.queue().failedCount()).toBe(1);

    reasonGone = true;
    expect(await kit.queue().retry(bad)).toBe(true);
    await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(2));
    await kit.engine().whenIdle();

    expect(kit.transport.keys[1]).not.toBe(bad);
    expect(kit.transport.requests[1]).toMatchObject({
      method: NEW_ITEM.method,
      url: NEW_ITEM.url,
      body: NEW_ITEM.body,
    });
    expect(await listOf(kit.db)).toEqual([]);
    expect(kit.queue().failedCount()).toBe(0);
  });

  it('keeps the new key of a manual retry while there is no definitive answer', async () => {
    const kit = setupQueue();
    kit.transport.script = [problem(422, 'client-clock-ahead'), networkError(), ok(503), ok(200)];
    const bad = await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    await kit.queue().retry(bad);
    await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(2));
    await kit.engine().whenIdle();
    // Sem resposta definitiva não há o que reenviar à mão: a chave é a mesma até o servidor responder.
    expect(await kit.queue().retry(kit.transport.keys[1])).toBe(false);
    for (let i = 0; i < 2; i++) {
      kit.runtime.advance(5 * 60_000);
      await kit.engine().whenIdle();
    }

    const [first, ...retried] = kit.transport.keys;
    expect(first).toBe(bad);
    expect(retried).toHaveLength(3);
    expect(new Set(retried).size).toBe(1);
    expect(retried[0]).not.toBe(bad);
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('a manual retry keeps the place of the item in the sending order', async () => {
    const kit = setupQueue();
    kit.transport.script = [problem(404, 'session-not-found')];
    kit.pause();
    const bad = await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 1 } });
    kit.resume();
    await settle(kit);

    kit.pause();
    await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 2 } });
    await kit.queue().retry(bad);
    expect((await listOf(kit.db)).map((row) => row.body)).toEqual([{ n: 1 }, { n: 2 }]);
    kit.resume();
    await kit.engine().drain({ force: true });

    expect(kit.transport.requests.map((r) => r.body)).toEqual([{ n: 1 }, { n: 1 }, { n: 2 }]);
  });

  describe('an item that keeps getting a server error of its own', () => {
    const MINUTE = 60_000;
    type Kit = ReturnType<typeof setupQueue>;

    /** O servidor responde `answer()` ao item de corpo `{ n: 1 }` e aceita qualquer outro. */
    function answerFirstWith(kit: Kit, answer: () => SendOutcome) {
      kit.transport.script = Array.from({ length: 200 }, () => async () => {
        const body = kit.transport.requests.at(-1)!.body as { n: number };
        return body.n === 1 ? answer() : ok(201);
      });
    }

    async function enqueueTwo(kit: Kit): Promise<string[]> {
      kit.pause();
      const ids = [
        await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 1 } }),
        await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 2 } }),
      ];
      await kit.engine().start();
      await kit.engine().whenIdle();
      kit.resume();
      return ids;
    }

    /** Faz `times` tentativas, cada uma `gapMs` depois da anterior, sem esperar o backoff. */
    async function attempt(kit: Kit, times: number, gapMs = 0) {
      for (let i = 0; i < times; i++) {
        kit.runtime.time += gapMs;
        await kit.engine().drain({ force: true });
      }
    }

    const sent = (kit: Kit) => kit.transport.requests.map((r) => (r.body as { n: number }).n);

    it('becomes failed after 8 answers and 30 minutes, and the next item is sent', async () => {
      const kit = setupQueue();
      answerFirstWith(kit, () => ok(500));
      const [first] = await enqueueTwo(kit);

      await attempt(kit, 1);
      await attempt(kit, 9, MINUTE);
      await attempt(kit, 1, 21 * MINUTE - 1);
      expect(sent(kit)).toEqual(Array(11).fill(1));
      expect((await listOf(kit.db)).map((row) => row.status)).toEqual(['pending', 'pending']);

      await attempt(kit, 1, 1);
      expect(sent(kit)).toEqual([...Array(12).fill(1), 2]);
      const rows = await listOf(kit.db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: first, status: 'failed', lastError: 'http-500' });
      expect(kit.queue().failedCount()).toBe(1);
      expect(kit.queue().pendingCount()).toBe(0);
    });

    it('waits for the 8th answer even when the 30 minutes have passed', async () => {
      const kit = setupQueue();
      answerFirstWith(kit, () => ok(500));
      await enqueueTwo(kit);

      await attempt(kit, 7, 40 * MINUTE);
      expect(sent(kit)).toEqual(Array(7).fill(1));
      expect(kit.queue().failedCount()).toBe(0);

      await attempt(kit, 1, 1);
      expect(sent(kit)).toEqual([...Array(8).fill(1), 2]);
      expect(kit.queue().failedCount()).toBe(1);
    });

    it.each<[string, SendOutcome]>([
      ['a network error', networkError()],
      ['401', ok(401)],
      ['408', ok(408)],
      ['429', ok(429)],
      ['idempotency-in-progress', problem(409, 'idempotency-in-progress')],
      ['502', ok(502)],
      ['503', ok(503)],
      ['504', ok(504)],
      ['503 while the server wakes up', ok(503, { 'x-render-routing': 'hibernate-wake' })],
    ])('a run of any length of %s never fails the item', async (_, outcome) => {
      const kit = setupQueue();
      answerFirstWith(kit, () => outcome);
      await enqueueTwo(kit);

      await attempt(kit, 40, 10 * MINUTE);
      expect(sent(kit)).toEqual(Array(40).fill(1));
      expect(kit.queue().failedCount()).toBe(0);
      expect(kit.queue().pendingCount()).toBe(2);
    });

    it('an unavailable server in between neither counts nor clears the count', async () => {
      const kit = setupQueue();
      let answer = ok(500);
      answerFirstWith(kit, () => answer);
      await enqueueTwo(kit);

      await attempt(kit, 4, 10 * MINUTE);
      answer = ok(503);
      await attempt(kit, 6, 10 * MINUTE);
      answer = ok(500);
      await attempt(kit, 3, 10 * MINUTE);
      expect(kit.queue().failedCount()).toBe(0);

      await attempt(kit, 1, 10 * MINUTE);
      expect(kit.queue().failedCount()).toBe(1);
      expect(sent(kit)).toEqual([...Array(14).fill(1), 2]);
    });

    it('keeps the count and the first moment across a reload', async () => {
      const db = createTestDb();
      const before = setupQueue(db);
      answerFirstWith(before, () => ok(500));
      await enqueueTwo(before);
      await attempt(before, 5, 5 * MINUTE);
      const time = before.runtime.time;

      TestBed.resetTestingModule();
      const after = setupQueue(db);
      after.runtime.time = time;
      answerFirstWith(after, () => ok(500));
      after.pause();
      await after.engine().start();
      after.resume();
      await attempt(after, 2, 5 * MINUTE);
      expect(sent(after)).toEqual([1, 1]);

      await attempt(after, 1, 5 * MINUTE);
      expect(sent(after)).toEqual([1, 1, 1, 2]);
      expect(after.queue().failedCount()).toBe(1);
    });

    it('starts again from zero on a manual retry', async () => {
      const kit = setupQueue();
      answerFirstWith(kit, () => ok(500));
      const [first] = await enqueueTwo(kit);
      await attempt(kit, 8, 10 * MINUTE);
      expect(kit.queue().failedCount()).toBe(1);

      const before = kit.transport.requests.length;
      expect(await kit.queue().retry(first)).toBe(true);
      await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(before + 1));
      await kit.engine().whenIdle();
      await attempt(kit, 6, 10 * MINUTE);
      expect(kit.transport.requests).toHaveLength(before + 7);
      expect(kit.queue().failedCount()).toBe(0);

      await attempt(kit, 1, 10 * MINUTE);
      expect(kit.queue().failedCount()).toBe(1);
    });

    it('restarts the interval when the first moment is in the future', async () => {
      const kit = setupQueue();
      answerFirstWith(kit, () => ok(500));
      await enqueueTwo(kit);
      kit.runtime.time += 24 * 60 * MINUTE;
      await attempt(kit, 1);
      kit.runtime.time -= 24 * 60 * MINUTE;

      await attempt(kit, 10, MINUTE);
      expect(kit.queue().failedCount()).toBe(0);
      await attempt(kit, 1, 21 * MINUTE - 1);
      expect(kit.queue().failedCount()).toBe(0);

      await attempt(kit, 1, 1);
      expect(kit.queue().failedCount()).toBe(1);
    });

    it('takes both limits from the engine parameter', async () => {
      const kit = setupQueue();
      TestBed.overrideProvider(SERVER_ERROR_LIMITS, {
        useValue: { answers: 2, spanMs: MINUTE },
      });
      answerFirstWith(kit, () => ok(500));
      await enqueueTwo(kit);

      await attempt(kit, 1);
      await attempt(kit, 1, MINUTE - 1);
      expect(kit.queue().failedCount()).toBe(0);
      await attempt(kit, 1, 1);
      expect(kit.queue().failedCount()).toBe(1);
    });

    it('reads a row stored without a count as zero, whatever its attempts', async () => {
      const db = createTestDb();
      await db.outbox.add({
        id: '0199aaaa-0000-7000-8000-000000000003',
        method: 'POST',
        url: '/api/v1/test/items',
        body: { n: 1 },
        module: 'teste',
        createdAt: 1,
        attempts: 50,
        nextAttemptAt: 0,
        status: 'pending',
        lastError: 'http-500',
        revision: 0,
      });
      const kit = setupQueue(db);
      kit.pause();
      await kit.engine().start();
      kit.resume();
      answerFirstWith(kit, () => ok(500));

      await attempt(kit, 7, 10 * MINUTE);
      expect((await listOf(db))[0]).toMatchObject({ status: 'pending', attempts: 57 });
      await attempt(kit, 1, 10 * MINUTE);
      expect((await listOf(db))[0]).toMatchObject({ status: 'failed', attempts: 58 });
    });
  });

  describe('what must never delete the queue', () => {
    it('network error, 401 and a real logout leave every item in place', async () => {
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'entrar', component: Blank }]),
          { provide: AuthApi, useValue: { logout: vi.fn().mockResolvedValue(undefined) } },
        ],
      });
      const kit = setupQueue();
      const session = TestBed.inject(SessionState);
      kit.transport.fallback = ok(401);
      kit.pause();
      const ids = [
        await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 1 } }),
        await kit.queue().enqueue({ ...NEW_ITEM, body: { n: 2 } }),
      ];
      kit.resume();
      session.setToken('token-de-teste', 600);
      const idsNow = async () => (await listOf(kit.db)).map((r) => r.id);

      kit.transport.script = [networkError()];
      await kit.engine().start();
      await kit.engine().drain({ force: true });
      expect(await idsNow()).toEqual(ids);

      await kit.engine().drain({ force: true }); // 401
      expect(await idsNow()).toEqual(ids);

      expect(await TestBed.inject(AuthService).logout()).toBe(true);
      expect(session.status()).toBe('anonymous');
      expect(await idsNow()).toEqual(ids);

      // Deslogado, nada é enviado e nada é apagado.
      const sent = kit.transport.requests.length;
      await kit.engine().drain({ force: true });
      expect(kit.transport.requests).toHaveLength(sent);
      expect(await idsNow()).toEqual(ids);
      expect(kit.queue().pendingCount()).toBe(2);
    });

    it('sends what waited for a session as soon as one exists, with the original keys', async () => {
      const kit = setupQueue();
      const session = TestBed.inject(SessionState);
      session.clear('anonymous');
      const id = await kit.queue().enqueue(NEW_ITEM);
      await settle(kit);
      expect(kit.transport.requests).toHaveLength(0);

      session.setToken('t', 600);
      TestBed.tick();
      await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(1));
      await kit.engine().whenIdle();
      expect(kit.transport.keys).toEqual([id]);
      expect(await listOf(kit.db)).toEqual([]);
    });
  });

  it('does not touch the network while offline and sends when the connection returns, ignoring the backoff', async () => {
    setOnline(false);
    const kit = setupQueue();
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    expect(kit.transport.requests).toHaveLength(0);
    expect(kit.queue().pendingCount()).toBe(1);

    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(1));
    await kit.engine().whenIdle();
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('the online event retries immediately even in the middle of a backoff', async () => {
    const kit = setupQueue();
    kit.transport.script = [networkError()];
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    expect((await listOf(kit.db))[0].nextAttemptAt).toBeGreaterThan(kit.runtime.now());

    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(2));
    await kit.engine().whenIdle();
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('syncNow tries right away without waiting for the backoff', async () => {
    const kit = setupQueue();
    kit.transport.script = [networkError()];
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);

    await kit.queue().syncNow();
    expect(kit.transport.requests).toHaveLength(2);
    expect(await listOf(kit.db)).toEqual([]);
  });

  it('returning to the foreground triggers a forced pass; the 30 s timer respects the backoff', async () => {
    const kit = setupQueue();
    kit.transport.script = [networkError()];
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);

    // O temporizador de 30 s só tenta depois do prazo do backoff (aqui 2 s): já passou, então envia.
    kit.runtime.advance(POLL_INTERVAL_MS);
    await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(2));
    await kit.engine().whenIdle();

    kit.transport.script = [networkError()];
    await kit.queue().enqueue(NEW_ITEM);
    await kit.engine().whenIdle();
    await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(3));
    await kit.engine().whenIdle();
    const before = kit.transport.requests.length;

    // voltar para a aba ignora a espera
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(kit.transport.requests.length).toBeGreaterThan(before));
    await kit.engine().whenIdle();
    expect(await listOf(kit.db)).toEqual([]);
  });

  describe('timers', () => {
    it('there is no timer without pending items', async () => {
      const kit = setupQueue();
      await settle(kit);
      expect(kit.runtime.activeTimers).toBe(0);

      await kit.queue().enqueue(NEW_ITEM);
      await settle(kit);
      expect(kit.queue().pendingCount()).toBe(0);
      expect(kit.runtime.activeTimers).toBe(0);
    });

    it('while something is pending and the page is visible the 30 s timer and the retry wake exist, and they go away when the queue empties', async () => {
      const kit = setupQueue();
      kit.transport.script = [networkError()];
      await kit.queue().enqueue(NEW_ITEM);
      await settle(kit);
      expect(kit.runtime.activeTimers).toBe(2); // temporizador de 30 s + acordar no prazo do backoff

      kit.runtime.advance(POLL_INTERVAL_MS);
      await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(2));
      await kit.engine().whenIdle();
      expect(await listOf(kit.db)).toEqual([]);
      expect(kit.runtime.activeTimers).toBe(0);
    });

    it('a hidden page keeps no timer, and failed items alone never keep one alive', async () => {
      const kit = setupQueue();
      kit.transport.script = [problem(422, 'validation-failed')];
      await kit.queue().enqueue(NEW_ITEM);
      await settle(kit);
      expect(kit.queue().failedCount()).toBe(1);
      expect(kit.runtime.activeTimers).toBe(0);

      kit.transport.script = [networkError()];
      await kit.queue().enqueue(NEW_ITEM);
      await settle(kit);
      expect(kit.runtime.activeTimers).toBe(2);
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(kit.runtime.activeTimers).toBe(0);
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    });
  });

  describe('between tabs', () => {
    it('does not send while another tab holds the lock, and sends once it is released', async () => {
      const kit = setupQueue();
      const release = kit.locks.holdExternally(syncLockName(TEST_ACCOUNT));
      await kit.queue().enqueue(NEW_ITEM);
      await settle(kit);
      expect(kit.transport.requests).toHaveLength(0);
      expect(kit.queue().pendingCount()).toBe(1);

      release();
      kit.runtime.advance(POLL_INTERVAL_MS);
      await vi.waitFor(() => expect(kit.transport.requests).toHaveLength(1));
      await kit.engine().whenIdle();
      expect(await listOf(kit.db)).toEqual([]);
    });

    it('two engines on the same database and lock never send at the same time', async () => {
      const kit = setupQueue();
      const gate = deferred();
      kit.transport.gate = gate.promise;
      await kit.queue().enqueue(NEW_ITEM);

      const other = runInInjectionContext(kit.scopes().sync()!.injector, () => new SyncEngine());
      const first = kit.engine().start();
      await vi.waitFor(() => expect(kit.transport.inFlight).toBe(1));
      const second = other.start();
      await second; // não consegue o bloqueio: volta sem enviar
      expect(kit.transport.requests).toHaveLength(1);

      gate.open();
      await first;
      expect(kit.transport.maxInFlight).toBe(1);
      expect(await listOf(kit.db)).toEqual([]);
    });
  });

  it('puts back to pending whatever a closed tab left as sending, and sends it with the same key', async () => {
    const db = createTestDb();
    await db.outbox.add({
      id: '0199aaaa-0000-7000-8000-000000000001',
      method: 'POST',
      url: '/api/v1/test/items',
      body: { n: 1 },
      module: 'teste',
      createdAt: 1,
      attempts: 1,
      nextAttemptAt: 0,
      status: 'sending',
      lastError: null,
      revision: 0,
    });
    const kit = setupQueue(db);

    await kit.engine().start();
    await kit.engine().whenIdle();

    expect(kit.transport.keys).toEqual(['0199aaaa-0000-7000-8000-000000000001']);
    expect(await listOf(db)).toEqual([]);
  });

  it('also puts back a sending row left by a tab that closed after this tab had already made its first pass', async () => {
    const db = createTestDb();
    const kit = setupQueue(db);
    await kit.engine().start();
    await kit.engine().whenIdle();
    expect(kit.transport.keys).toEqual([]);

    // A outra aba enviava este item e foi descartada no meio do envio; esta aba passa a segurar o bloqueio.
    await db.outbox.add({
      id: '0199aaaa-0000-7000-8000-000000000002',
      method: 'POST',
      url: '/api/v1/test/items',
      body: { n: 2 },
      module: 'teste',
      createdAt: 2,
      attempts: 1,
      nextAttemptAt: 0,
      status: 'sending',
      lastError: null,
      revision: 0,
    });
    await kit.queue().syncNow();
    await kit.engine().whenIdle();

    expect(kit.transport.keys).toEqual(['0199aaaa-0000-7000-8000-000000000002']);
    expect(await listOf(db)).toEqual([]);
  });

  it('hydrates the counters from the database on start (items survive a reload)', async () => {
    const db = createTestDb();
    const first = setupQueue(db);
    first.transport.script = [networkError()];
    await first.queue().enqueue(NEW_ITEM);
    await first.engine().start();
    expect(first.queue().pendingCount()).toBe(1);

    // "Recarregar": outro TestBed, mesmo banco.
    TestBed.resetTestingModule();
    const second = setupQueue(db);
    expect(second.queue().pendingCount()).toBe(0); // ainda não hidratou
    second.transport.gate = new Promise(() => undefined); // não termina: observa o estado hidratado
    void second.engine().start();
    await vi.waitFor(() => expect(second.queue().pendingCount()).toBe(1));
  });

  describe('a start that failed', () => {
    /** Um item de uma abertura anterior e o banco falhando uma vez, na primeira leitura desta. */
    async function setupFailingOnce() {
      const db = createTestDb();
      const before = setupQueue(db);
      before.pause();
      const id = await before.queue().enqueue(NEW_ITEM);
      await settle(before);

      TestBed.resetTestingModule();
      const kit = setupQueue(db);
      const refresh = vi
        .spyOn(kit.store(), 'refresh')
        .mockRejectedValueOnce(new Error('banco falhou'));
      return { kit, id, refresh };
    }

    it('can be tried again, and the next start sends what was pending', async () => {
      const { kit, id } = await setupFailingOnce();

      await expect(kit.engine().start()).rejects.toThrow('banco falhou');
      expect(kit.transport.keys).toEqual([]);
      await kit.engine().start();

      expect(kit.transport.keys).toEqual([id]);
      expect(await listOf(kit.db)).toEqual([]);
    });

    it('is shared by the calls made at the same time, and so is the next one', async () => {
      const { kit, id, refresh } = await setupFailingOnce();

      const failed = await Promise.allSettled([kit.engine().start(), kit.engine().start()]);
      expect(failed.map((result) => result.status)).toEqual(['rejected', 'rejected']);
      expect(refresh).toHaveBeenCalledTimes(1);

      const again = kit.engine().start();
      expect(kit.engine().start()).toBe(again);
      await again;
      expect(kit.engine().start()).toBe(again);
      expect(kit.transport.keys).toEqual([id]);
    });

    it('does not break the queue for who waits for it: start() and syncNow() work on the next call', async () => {
      const { kit, id } = await setupFailingOnce();

      // O que o puxador do Treino faz: `start()` da fila na partida e, no botão, `start()` de novo e `syncNow()`.
      await expect(kit.queue().start()).rejects.toThrow('banco falhou');
      await kit.queue().start();
      await kit.queue().syncNow();

      expect(kit.transport.keys).toEqual([id]);
      expect(kit.queue().pendingCount()).toBe(0);
    });

    it('is tried again when the connection returns, without anyone calling start()', async () => {
      const { kit, id } = await setupFailingOnce();
      await expect(kit.engine().start()).rejects.toThrow('banco falhou');

      window.dispatchEvent(new Event('online'));

      await vi.waitFor(async () => expect(await listOf(kit.db)).toEqual([]));
      expect(kit.transport.keys).toEqual([id]);
    });
  });

  it('a transport that throws is treated as a network failure and the item stays', async () => {
    const kit = setupQueue();
    kit.transport.script = [() => Promise.reject(new Error('quebrou'))];
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);

    const [row] = await listOf(kit.db);
    expect(row).toMatchObject({ status: 'pending', lastError: 'network', attempts: 1 });
  });

  it('records when the last item was accepted', async () => {
    const kit = setupQueue();
    expect(kit.queue().lastSyncAt()).toBeNull();
    await kit.queue().enqueue(NEW_ITEM);
    await settle(kit);
    expect(kit.queue().lastSyncAt()).toBe(kit.runtime.now());
  });

  it('reports syncing while a send is in flight', async () => {
    const kit = setupQueue();
    const gate = deferred();
    kit.transport.gate = gate.promise;
    await kit.queue().enqueue(NEW_ITEM);
    const run = kit.engine().start();
    await vi.waitFor(() => expect(kit.queue().syncing()).toBe(true));
    gate.open();
    await run;
    await vi.waitFor(() => expect(kit.queue().syncing()).toBe(false));
  });

  it('holds the automatic reload while a send is in flight (without ever asking the person), and lets go after', async () => {
    const kit = setupQueue();
    const unsaved = TestBed.inject(UnsavedWork);
    expect(unsaved.reasons()).toEqual([]);
    const gate = deferred();
    kit.transport.gate = gate.promise;
    await kit.queue().enqueue(NEW_ITEM);
    const run = kit.engine().start();
    await vi.waitFor(() => expect(unsaved.reasons()).toContain('sync'));
    expect(unsaved.hasUnsaved()).toBe(true);
    expect(unsaved.isInUse()).toBe(true);
    expect(unsaved.needsConfirmation()).toBe(false);
    gate.open();
    await run;
    await vi.waitFor(() => expect(unsaved.reasons()).not.toContain('sync'));
  });

  it('stops holding the reload for an engine that has been "sending" for too long', async () => {
    const kit = setupQueue();
    const unsaved = TestBed.inject(UnsavedWork);
    kit.transport.gate = new Promise(() => undefined); // nunca termina
    await kit.queue().enqueue(NEW_ITEM);
    void kit.engine().start();
    await vi.waitFor(() => expect(unsaved.reasons()).toContain('sync'));
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + AUTO_REQUEST_MAX_AGE_MS + 1);
      expect(unsaved.reasons()).not.toContain('sync');
    } finally {
      vi.useRealTimers();
    }
  });

  it('exposes a transport port so other code (and tests) can replace the sender', () => {
    const kit = setupQueue();
    expect(kit.transport).toBeInstanceOf(FakeTransport);
  });
});
