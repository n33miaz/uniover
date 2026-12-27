import { QueueStorageFullError } from '../../../../core/offline-queue/outbox-store';
import { toSessionBody, toSetBody } from './session';
import { sessionPath, setPath } from './session-api';
import type { ResendResult } from './session-repository-types';
import type { SessionWritesContext } from './session-writes';

const QUEUE_MODULE = 'training';

/** Ver `SessionRepository.resendSession`. */
export async function resendSession(
  { db, queue }: Pick<SessionWritesContext, 'db' | 'queue'>,
  sessionId: string,
): Promise<ResendResult> {
  const session = await db.sessions.get(sessionId);
  if (session === undefined) return { status: 'not-found' };

  // Treino apagado: só a lápide importa (o servidor apaga as séries sozinho).
  const sets =
    session.deletedAt === null
      ? (await db.sets.where('sessionId').equals(sessionId).toArray()).sort(
          (a, b) => a.position - b.position || a.completedAt - b.completedAt,
        )
      : [];

  const queued: string[] = [];
  try {
    queued.push(
      await queue.enqueue({
        method: 'PUT',
        module: QUEUE_MODULE,
        url: sessionPath(session.id),
        body: toSessionBody(session),
      }),
    );
    for (const set of sets) {
      queued.push(
        await queue.enqueue({
          method: 'PUT',
          module: QUEUE_MODULE,
          url: setPath(sessionId, set.id),
          body: toSetBody(set),
        }),
      );
    }
  } catch (error) {
    for (const key of queued) await queue.discard(key);
    if (error instanceof QueueStorageFullError) return { status: 'storage-full' };
    throw error;
  }

  // Os pedidos recusados deste treino saem: os novos os substituem.
  const base = sessionPath(sessionId);
  for (const item of await queue.items()) {
    const ofThisSession = item.url === base || item.url.startsWith(`${base}/`);
    if (item.status === 'failed' && ofThisSession && !queued.includes(item.id)) {
      await queue.discard(item.id);
    }
  }
  return { status: 'queued', requests: queued.length };
}
