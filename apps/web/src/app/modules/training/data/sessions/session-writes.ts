import type { OfflineQueue } from '../../../../core/offline-queue/offline-queue';
import { type UnsentRequest, commitAndQueue } from '../sync/unsent-writes';
import type { TrainingDb } from '../training-db';
import { type LocalSession, type LocalSet, toSessionBody, toSetBody } from './session';
import { sessionPath, setPath } from './session-api';

export interface PendingWrite {
  readonly table: 'sessions' | 'sets';
  readonly written: LocalSession | LocalSet;
  readonly previous: LocalSession | LocalSet | undefined;
  /** `false` na linha que só muda aqui (o servidor faz a mesma mudança sozinho, como as séries de um treino apagado). */
  readonly enqueue: boolean;
}

export interface MetaChange {
  readonly put?: Readonly<Record<string, unknown>>;
  readonly remove?: readonly string[];
}

export interface SessionWritesContext {
  readonly db: TrainingDb;
  readonly queue: OfflineQueue;
  /** Avisa quem mostra a tela, depois de gravar e depois de desfazer. */
  readonly changed: () => void;
}

/**
 * Grava no banco local (e mexe no `meta`) numa transação e enfileira um `PUT` por escrita, na ordem dada. `false` = a
 * fila recusou por falta de espaço: o que já tinha entrado na fila é descartado e as gravações locais são desfeitas.
 *
 * `precondition` (opcional) roda DENTRO da transação, antes de qualquer gravação: devolver algo recusa a escrita (nada é
 * gravado nem enfileirado) e esse algo é o resultado. A transação do IndexedDB não roda junto com outra sobre as mesmas
 * tabelas, nem vinda de outra aba, então a decisão e a gravação são uma coisa só.
 */
export async function commitSessionWrites<R extends object = never>(
  { db, queue, changed }: SessionWritesContext,
  writes: readonly PendingWrite[],
  meta: MetaChange = {},
  precondition?: () => Promise<R | undefined>,
): Promise<boolean | R> {
  const metaKeys = [...Object.keys(meta.put ?? {}), ...(meta.remove ?? [])];
  const metaBefore = await db.meta.bulkGet(metaKeys);

  return commitAndQueue<R>(db, queue, {
    tables: [db.sessions, db.sets],
    requests: writes.filter((write) => write.enqueue).map(toRequest),
    apply: async () => {
      const reason = precondition ? await precondition() : undefined;
      if (reason !== undefined) return reason;
      const sessions = writes
        .filter((w) => w.table === 'sessions')
        .map((w) => w.written as LocalSession);
      const sets = writes.filter((w) => w.table === 'sets').map((w) => w.written as LocalSet);
      if (sessions.length > 0) await db.sessions.bulkPut(sessions);
      if (sets.length > 0) await db.sets.bulkPut(sets);
      for (const [key, value] of Object.entries(meta.put ?? {})) await db.meta.put({ key, value });
      if (meta.remove?.length) await db.meta.bulkDelete([...meta.remove]);
      return undefined;
    },
    revert: () => undo(db, writes, metaKeys, metaBefore),
    changed,
  });
}

/** Desfaz as gravações locais que a fila recusou; só mexe na linha se ela ainda é a que foi gravada. */
async function undo(
  db: TrainingDb,
  writes: readonly PendingWrite[],
  metaKeys: readonly string[],
  metaBefore: readonly ({ key: string; value: unknown } | undefined)[],
): Promise<void> {
  for (const { table, written, previous } of writes) {
    if (table === 'sessions') {
      const current = await db.sessions.get(written.id);
      if (current === undefined || current.clientUpdatedAt !== written.clientUpdatedAt) continue;
      if (previous) await db.sessions.put(previous as LocalSession);
      else await db.sessions.delete(written.id);
    } else {
      const current = await db.sets.get(written.id);
      if (current === undefined || current.clientUpdatedAt !== written.clientUpdatedAt) continue;
      if (previous) await db.sets.put(previous as LocalSet);
      else await db.sets.delete(written.id);
    }
  }
  for (const [index, key] of metaKeys.entries()) {
    const before = metaBefore[index];
    if (before) await db.meta.put(before);
    else await db.meta.delete(key);
  }
}

/** O `PUT` que leva a linha ao servidor. */
function toRequest({ table, written }: PendingWrite): UnsentRequest {
  if (table === 'sessions') {
    return { url: sessionPath(written.id), body: toSessionBody(written as LocalSession) };
  }
  const set = written as LocalSet;
  return { url: setPath(set.sessionId, set.id), body: toSetBody(set) };
}
