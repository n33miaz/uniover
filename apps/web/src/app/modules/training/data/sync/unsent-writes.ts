import type { Table } from 'dexie';
import type { OfflineQueue } from '../../../../core/offline-queue/offline-queue';
import { QueueStorageFullError } from '../../../../core/offline-queue/outbox-store';
import { uuidV7 } from '../../../../core/offline-queue/uuid-v7';
import type { TrainingDb } from '../training-db';

/**
 * A linha mora no banco do Treino e o pedido, no banco da fila: não há transação que cubra os dois. Se o app morre entre
 * uma gravação e a outra, a linha ficaria no aparelho sem nunca ser enviada. Por isso cada pedido é anotado no `meta` na
 * MESMA transação da linha e a anotação só sai depois de a fila aceitar; o que sobrou volta à fila na partida.
 *
 * A anotação é por escrita (não por linha) e leva o pedido pronto, com o `clientUpdatedAt` da hora: reenviar é seguro,
 * porque o servidor ignora o que for mais velho do que já tem. Ela mora no banco da conta, então nunca passa para outra.
 */
const UNSENT_PREFIX = 'unsent:';
const QUEUE_MODULE = 'training';

/** O `PUT` de uma linha. */
export interface UnsentRequest {
  readonly url: string;
  readonly body: unknown;
}

export interface LocalCommit<R> {
  /** Tabelas que `apply` e `revert` usam (o `meta` já entra sozinho). */
  readonly tables: readonly Table[];
  /** Os pedidos, na ordem em que devem ser enviados. */
  readonly requests: readonly UnsentRequest[];
  /** Grava as linhas, dentro da transação. Devolver algo recusa a escrita: nada pode ter sido gravado até ali. */
  readonly apply: () => Promise<R | undefined>;
  /** Desfaz as linhas, dentro de outra transação, quando a fila recusou por falta de espaço. */
  readonly revert: () => Promise<void>;
  /** Avisa quem mostra a tela, depois de gravar e depois de desfazer. */
  readonly changed: () => void;
}

/**
 * Grava no banco local e enfileira os pedidos. `true` = guardado; `false` = a fila recusou por falta de espaço e a gravação
 * local foi desfeita; outro valor = a recusa que `apply` devolveu. Com outro erro da fila (a conta do aparelho mudou, o banco
 * falhou) a gravação já está no aparelho e fica: o que não entrou na fila segue anotado e vai na próxima partida.
 */
export async function commitAndQueue<R extends object | string = never>(
  db: TrainingDb,
  queue: OfflineQueue,
  commit: LocalCommit<R>,
): Promise<boolean | R> {
  const tables = [...new Set<Table>([...commit.tables, db.meta])];
  // Os ids v7 crescem, então a ordem das chaves é a ordem das escritas.
  const marks = commit.requests.map((value) => ({ key: `${UNSENT_PREFIX}${uuidV7()}`, value }));
  const keys = marks.map((mark) => mark.key);

  const refusal = await db.transaction('rw', tables, async () => {
    const reason = await commit.apply();
    if (reason === undefined) await db.meta.bulkPut(marks);
    return reason;
  });
  if (refusal !== undefined) return refusal;
  commit.changed();

  const queued: string[] = [];
  try {
    for (const request of commit.requests) queued.push(await send(queue, request));
  } catch (error) {
    if (error instanceof QueueStorageFullError) {
      for (const id of queued) await queue.discard(id);
      await db.transaction('rw', tables, async () => {
        await commit.revert();
        await db.meta.bulkDelete(keys);
      });
      commit.changed();
      return false;
    }
  }
  // Só sai a anotação do que a fila guardou. Se ela não sair agora, o pior caso é um reenvio que o servidor ignora.
  await db.meta.bulkDelete(keys.slice(0, queued.length)).catch(() => undefined);
  return true;
}

/**
 * Na partida, antes do primeiro puxar: põe na fila, na ordem em que foram feitas, as escritas que não chegaram a ela. Se a
 * fila recusar uma, ela e as seguintes continuam anotadas para a próxima partida.
 */
export async function requeueUnsent(db: TrainingDb, queue: OfflineQueue): Promise<void> {
  const marks = await db.meta.where('key').startsWith(UNSENT_PREFIX).sortBy('key');
  for (const mark of marks) {
    await send(queue, mark.value as UnsentRequest);
    await db.meta.delete(mark.key);
  }
}

function send(queue: OfflineQueue, { url, body }: UnsentRequest): Promise<string> {
  return queue.enqueue({ method: 'PUT', module: QUEUE_MODULE, url, body });
}
