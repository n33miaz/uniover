import type { OfflineQueue } from '../../../../core/offline-queue/offline-queue';
import { QueueStorageFullError } from '../../../../core/offline-queue/outbox-store';
import { createTrainingTestDb } from '../sync/training-test-kit';
import { toLocalSession, toLocalSet } from './session';
import { sessionDto, setDto } from './session-data-test-kit';
import { type PendingWrite, commitSessionWrites } from './session-writes';

const session = toLocalSession(sessionDto('s1'));
const set = toLocalSet(setDto('a', 's1'));
const added: PendingWrite[] = [
  { table: 'sessions', written: session, previous: undefined, enqueue: true },
  { table: 'sets', written: set, previous: undefined, enqueue: false },
];

/** Fila falsa: guarda os endereços aceitos; `full` faz a gravação seguinte estourar o espaço. */
function setup() {
  const db = createTrainingTestDb();
  const urls: string[] = [];
  const state = { full: false, changes: 0 };
  const queue = {
    enqueue: async ({ url }: { url: string }) => {
      if (state.full) throw new QueueStorageFullError();
      urls.push(url);
      return url;
    },
    discard: async () => undefined,
  } as unknown as OfflineQueue;
  return { db, urls, state, context: { db, queue, changed: () => void state.changes++ } };
}

describe('commitSessionWrites', () => {
  it('writes every row and the meta, and queues only the writes marked for it', async () => {
    const t = setup();

    const saved = await commitSessionWrites(t.context, added, { put: { activeSessionId: 's1' } });

    expect(saved).toBe(true);
    expect(await t.db.sessions.get('s1')).toEqual(session);
    expect(await t.db.sets.get('a')).toEqual(set);
    expect((await t.db.meta.get('activeSessionId'))?.value).toBe('s1');
    expect(t.urls).toEqual(['/api/v1/training/sessions/s1']);
    expect(t.state.changes).toBe(1);
  });

  it('puts rows and meta back when the queue is full', async () => {
    const t = setup();
    await t.db.meta.put({ key: 'restEndsAt', value: 10 });
    t.state.full = true;

    const saved = await commitSessionWrites(t.context, added, {
      put: { activeSessionId: 's1' },
      remove: ['restEndsAt'],
    });

    expect(saved).toBe(false);
    expect(await t.db.sessions.count()).toBe(0);
    expect(await t.db.sets.count()).toBe(0);
    expect(await t.db.meta.get('activeSessionId')).toBeUndefined();
    expect((await t.db.meta.get('restEndsAt'))?.value).toBe(10);
    expect(t.state.changes).toBe(2);
  });

  it('writes nothing when the precondition refuses', async () => {
    const t = setup();

    const saved = await commitSessionWrites(t.context, added, {}, async () => ({ refused: true }));

    expect(saved).toEqual({ refused: true });
    expect(await t.db.sessions.count()).toBe(0);
    expect(t.urls).toEqual([]);
    expect(t.state.changes).toBe(0);
  });
});
