import type { OfflineQueue } from '../../../../core/offline-queue/offline-queue';
import { QueueStorageFullError } from '../../../../core/offline-queue/outbox-store';
import { createTrainingTestDb } from '../sync/training-test-kit';
import { toLocalSession, toLocalSet } from './session';
import { sessionDto, setDto } from './session-data-test-kit';
import { resendSession } from './session-repository-resend';

const BASE = '/api/v1/training/sessions/s1';

interface FakeItem {
  readonly id: string;
  readonly url: string;
  readonly status: 'pending' | 'failed';
}

/** Fila falsa com os pedidos já guardados; `failAt` faz a enésima gravação falhar com `error`. */
function setup(
  items: FakeItem[] = [],
  { failAt = 0, error = new QueueStorageFullError() as Error } = {},
) {
  const db = createTrainingTestDb();
  let calls = 0;
  const queue = {
    enqueue: async ({ url }: { url: string }) => {
      calls++;
      if (calls === failAt) throw error;
      const id = `new-${calls}`;
      items.push({ id, url, status: 'pending' });
      return id;
    },
    discard: async (id: string) => {
      items.splice(
        items.findIndex((item) => item.id === id),
        1,
      );
    },
    items: async () => [...items],
  } as unknown as OfflineQueue;
  return { db, items, context: { db, queue } };
}

async function seed({ db }: ReturnType<typeof setup>, deleted = false): Promise<void> {
  await db.sessions.put(toLocalSession(sessionDto('s1', { deleted })));
  await db.sets.bulkPut([
    toLocalSet(setDto('a', 's1', { position: 1 })),
    toLocalSet(setDto('b', 's1', { position: 0 })),
    toLocalSet(setDto('c', 's2')),
  ]);
}

describe('resendSession', () => {
  it('queues nothing for a session this device does not have', async () => {
    const t = setup();

    expect(await resendSession(t.context, 's1')).toEqual({ status: 'not-found' });
    expect(t.items).toEqual([]);
  });

  it('queues the session before its own sets, in the order of their positions', async () => {
    const t = setup();
    await seed(t);

    expect(await resendSession(t.context, 's1')).toEqual({ status: 'queued', requests: 3 });
    expect(t.items.map((item) => item.url)).toEqual([BASE, `${BASE}/sets/b`, `${BASE}/sets/a`]);
  });

  it('queues only the tombstone of a deleted session', async () => {
    const t = setup();
    await seed(t, true);

    expect(await resendSession(t.context, 's1')).toEqual({ status: 'queued', requests: 1 });
    expect(t.items.map((item) => item.url)).toEqual([BASE]);
  });

  it('removes only the refused requests of the same session', async () => {
    const t = setup([
      { id: 'refused', url: BASE, status: 'failed' },
      { id: 'refused-set', url: `${BASE}/sets/a`, status: 'failed' },
      { id: 'waiting', url: BASE, status: 'pending' },
      { id: 'other', url: `${BASE}0`, status: 'failed' },
    ]);
    await seed(t);

    await resendSession(t.context, 's1');

    expect(t.items.map((item) => item.id)).toEqual(['waiting', 'other', 'new-1', 'new-2', 'new-3']);
  });

  it('takes back what it queued and keeps the refused requests when the queue is full', async () => {
    const refused: FakeItem = { id: 'refused', url: BASE, status: 'failed' };
    const t = setup([refused], { failAt: 2 });
    await seed(t);

    expect(await resendSession(t.context, 's1')).toEqual({ status: 'storage-full' });
    expect(t.items).toEqual([refused]);
  });

  it('takes back what it queued and passes on any other error', async () => {
    const t = setup([], { failAt: 3, error: new Error('broken') });
    await seed(t);

    await expect(resendSession(t.context, 's1')).rejects.toThrow('broken');
    expect(t.items).toEqual([]);
  });
});
