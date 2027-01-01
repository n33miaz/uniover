import { TestBed } from '@angular/core/testing';
import { SendOutcome } from './classify-result';
import {
  NEW_ITEM,
  createTestDb,
  networkError,
  ok,
  problem,
  setupQueue,
} from './queue-test-kit';
import { OfflineDb } from './offline-db';
import { SERVER_ERROR_LIMITS } from './sync-engine';

function setOnline(value: boolean) {
  vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(value);
}

async function listOf(db: OfflineDb) {
  return db.outbox.orderBy('createdAt').toArray();
}

describe('an item that keeps getting a server error of its own', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setOnline(true);
  });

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
