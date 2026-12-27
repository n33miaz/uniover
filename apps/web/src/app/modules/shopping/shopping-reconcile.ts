import type { PendingOperation, Snapshot } from './shopping-model';

/*
 * O acerto da fila de escritas com o que o servidor respondeu, em funções puras: o desfecho de cada operação, os ids que
 * passam a valer e a compra ou a linha que o grupo já tinha.
 */

/** O `type` (sufixo) com que o servidor recusa abrir uma compra quando o grupo já tem uma aberta. */
export const PURCHASE_ALREADY_OPEN = 'shopping-purchase-already-open';

/**
 * As escritas de uma compra aberta neste aparelho, passadas para a compra que o servidor já tinha aberta: os itens e o
 * teto mudam de compra; o fechamento não vai junto (`dropped`), para ninguém fechar sem ver uma compra que é de todos.
 */
export function adoptPurchase(
  pending: readonly PendingOperation[],
  localId: string,
  serverId: string,
): {
  readonly changed: readonly PendingOperation[];
  readonly dropped: readonly PendingOperation[];
} {
  const changed: PendingOperation[] = [];
  const dropped: PendingOperation[] = [];
  for (const operation of pending) {
    if (operation.kind === 'purchaseItem' && operation.purchaseId === localId) {
      changed.push({ ...operation, purchaseId: serverId });
    } else if (operation.kind === 'budget' && operation.entityId === localId) {
      changed.push({ ...operation, entityId: serverId });
    } else if (operation.kind === 'closePurchase' && operation.entityId === localId) {
      dropped.push(operation);
    }
  }
  return { changed, dropped };
}

/**
 * A escrita com os ids que o servidor disse que valem: o registro dela e o produto a que ela se refere. Devolve a mesma
 * escrita quando nada muda.
 */
export function withIds(
  operation: PendingOperation,
  ids: ReadonlyMap<string, string>,
): PendingOperation {
  // O "apagar" pelo id daqui segue com ele: no servidor, apagar a cópia juntada não apaga o registro que ficou (que é de
  // outra pessoa também). Levado ao id que vale, ele apagaria esse registro.
  const entityId = operation.body['deleted'] === true ? undefined : ids.get(operation.entityId);
  const productId = ids.get(String(operation.body['productId'] ?? ''));
  if (!entityId && !productId) return operation;
  return {
    ...operation,
    ...(entityId ? { entityId } : {}),
    ...(productId ? { body: { ...operation.body, productId } } : {}),
  };
}

/**
 * O que acertar na fila depois de um envio. `ids`: registros criados aqui que o grupo já tinha (outro aparelho criou o
 * mesmo produto, o mesmo item, a mesma linha) e foram juntados; as escritas que ainda esperam passam a usar o registro
 * que vale. `purchase`: a compra aberta aqui que deu lugar à que o grupo já tinha (ver `adoptPurchase`).
 */
export function settleQueue(
  pending: readonly PendingOperation[],
  ids: ReadonlyMap<string, string>,
  purchase: { readonly from: string; readonly to: string } | null,
): {
  readonly changed: readonly PendingOperation[];
  readonly dropped: readonly PendingOperation[];
} {
  const changed = new Map<string, PendingOperation>();
  const queue = pending.map((operation) => {
    const next = withIds(operation, ids);
    if (next !== operation) changed.set(next.id, next);
    return next;
  });
  if (!purchase) return { changed: [...changed.values()], dropped: [] };
  const adopted = adoptPurchase(queue, purchase.from, purchase.to);
  for (const operation of adopted.changed) changed.set(operation.id, operation);
  for (const operation of adopted.dropped) changed.delete(operation.id);
  return { changed: [...changed.values()], dropped: adopted.dropped };
}

/**
 * As linhas de compra criadas neste aparelho, postas sobre as do servidor: uma compra tem uma linha por produto, e as
 * linhas nascem no servidor quando a compra abre. Uma escrita cuja linha o servidor não conhece passa a usar a linha
 * que ele tem para o mesmo produto; sem linha lá, todas as escritas do produto usam o id da primeira. Só entram as
 * compras que o servidor já confirmou (a que ainda espera a abertura na fila fica como está).
 */
export function alignLines(
  server: Snapshot,
  pending: readonly PendingOperation[],
): readonly PendingOperation[] {
  const serverLine = new Map<string, string>();
  for (const line of server.purchaseItems.values()) {
    if (!line.deleted) serverLine.set(`${line.purchaseId}|${line.productId}`, line.id);
  }
  const first = new Map<string, string>();
  const changed: PendingOperation[] = [];
  for (const operation of pending) {
    if (operation.kind !== 'purchaseItem' || !operation.purchaseId) continue;
    if (!server.purchases.has(operation.purchaseId)) continue;
    if (server.purchaseItems.has(operation.entityId)) continue;
    const key = `${operation.purchaseId}|${String(operation.body['productId'])}`;
    const target = serverLine.get(key) ?? first.get(key) ?? operation.entityId;
    first.set(key, target);
    if (target !== operation.entityId) changed.push({ ...operation, entityId: target });
  }
  return changed;
}

export type OperationOutcome = 'applied' | 'refused' | 'retry';

/**
 * O que fazer com o desfecho de uma operação do lote. Aplicada sai da fila. Recusada pelo servidor (dado inválido,
 * registro que não existe mais, conflito) também sai: quem decide o conflito é o servidor, e o feed traz o que vale.
 * O resto (sessão, limite de taxa, falha do servidor) fica na fila para a próxima tentativa.
 */
export function classifyResult(status: number): OperationOutcome {
  if (status >= 200 && status < 300) return 'applied';
  if (status === 400 || status === 404 || status === 409 || status === 410 || status === 422) {
    return 'refused';
  }
  return 'retry';
}
