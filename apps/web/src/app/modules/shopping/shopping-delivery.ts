import {
  DEFAULT_SERVER_ERROR_LIMITS,
  countServerError,
  isServerErrorOfItsOwn,
  reachedServerErrorLimits,
  type ServerErrorCount,
} from '../../core/offline-queue/classify-result';
import type { ShoppingDb } from './shopping-db';
import type { PendingOperation } from './shopping-model';
import type { OperationResult, ShoppingTransport, StorePorts } from './shopping-store-types';

/** Quantas operações vão num envio (o máximo que o servidor aceita). */
export const BATCH_SIZE = 50;

/** Recusas do pedido inteiro que repetir não muda (uma operação dele não é válida, ou o lote passou do tamanho). */
const REFUSED_BATCH = new Set([400, 413, 422]);

/** A operação como está no banco, com a contagem de respostas 500 (a regra da fila do Treino, `classify-result.ts`). */
type QueuedOperation = PendingOperation & Partial<ServerErrorCount>;

/** O status da falha de um envio; 0 quando não houve resposta. */
function statusOf(error: unknown): number {
  const status = (error as { readonly status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : 0;
}

/** O que o envio pede a quem guarda o retrato e a fila em memória (`ShoppingStore`). */
export interface DeliveryHost {
  /** Lança se a sessão em mãos não é da conta dona do banco. */
  guard(): void;
  /** Gives the group of this device to the queued writes that do not say theirs. */
  nameGroup(): Promise<void>;
  hasNewLines(batch: readonly PendingOperation[]): boolean;
  pull(): Promise<void>;
  settle(
    sending: readonly PendingOperation[],
    results: readonly OperationResult[],
  ): Promise<number>;
  setAside(operation: PendingOperation): Promise<void>;
}

/** O envio da fila gravada no aparelho: os lotes, a marca de enviado e a contagem de respostas 500. */
export class ShoppingDelivery {
  constructor(
    private readonly db: ShoppingDb,
    private readonly transport: ShoppingTransport,
    private readonly ports: Pick<StorePorts, 'now'>,
    private readonly host: DeliveryHost,
  ) {}

  /**
   * Marca o lote como enviado antes de enviá-lo, numa transação: o que `dropUnsent` descartou antes dela não sai, e o
   * que sai já não pode ser descartado. Devolve o lote como está gravado agora.
   */
  private async markSent(batch: readonly PendingOperation[]): Promise<PendingOperation[]> {
    return this.db.transaction('rw', this.db.operations, async () => {
      const current = (
        await this.db.operations.bulkGet(batch.map((operation) => operation.seq!))
      ).filter((operation): operation is PendingOperation => operation !== undefined);
      const marked = current.map((operation) =>
        operation.sent ? operation : { ...operation, sent: true as const },
      );
      await this.db.operations.bulkPut(marked);
      return marked;
    });
  }

  /** Esvazia a fila em lotes. Devolve falso se alguma operação ficou para depois (o envio para ali, para não martelar). */
  async flush(): Promise<boolean> {
    let aligned = false;
    const hunt = { on: false };
    for (;;) {
      const queue = await this.db.operations.orderBy('seq').limit(BATCH_SIZE).toArray();
      if (queue.length === 0) return true;
      if (queue.some((operation) => !operation.groupId)) {
        await this.host.nameGroup();
        continue;
      }
      // A abertura de uma compra fecha o lote: o que vem depois dela depende da resposta (a compra pode ser outra, e
      // as linhas nascem no servidor), então só é enviado depois de acertado com o que o servidor disser.
      const opening = queue.findIndex((operation) => operation.kind === 'openPurchase');
      const batch = opening < 0 ? queue : queue.slice(0, opening + 1);

      // Uma linha de compra criada aqui só é enviada depois de o aparelho ver as linhas que o servidor tem: é o que
      // impede duas linhas do mesmo produto (a segunda seria recusada e o toque, perdido). A conferência é sobre o
      // lote lido do banco, e o lote é lido de novo depois de acertado.
      if (!aligned && this.host.hasNewLines(batch)) {
        await this.host.pull();
        aligned = true;
        continue;
      }
      aligned = false;

      if (!(await this.deliver(batch, hunt))) return false;
    }
  }

  /**
   * Envia um lote e acerta a fila com a resposta; devolve falso se alguma operação ficou para depois. Se o servidor recusa
   * o pedido inteiro (uma operação dele não é válida), o lote é partido ao meio até a operação recusada ficar sozinha: ela
   * é posta de lado como uma recusa, e as outras seguem na ordem. Um 500 do pedido inteiro conta para a primeira operação
   * do lote; passado o limite, o lote é partido do mesmo jeito, mas só até pôr de lado UMA operação (`hunt`).
   */
  private async deliver(
    batch: readonly PendingOperation[],
    hunt: { on: boolean },
  ): Promise<boolean> {
    this.host.guard();
    const sending: QueuedOperation[] = await this.markSent(batch);
    if (sending.length === 0) return true;
    let results: readonly OperationResult[];
    try {
      results = await this.transport.send(sending);
    } catch (error) {
      const status = statusOf(error);
      const refused = REFUSED_BATCH.has(status);
      if (!refused) {
        // Rede, 401, 408, 429, servidor indisponível: como sempre, a fila espera a próxima tentativa.
        if (!isServerErrorOfItsOwn(status)) throw error;
        hunt.on ||= await this.worn(sending[0]);
        if (!hunt.on) throw error;
      }
      if (sending.length === 1) {
        hunt.on &&= refused;
        await this.host.setAside(sending[0]);
        return true;
      }
      const half = Math.ceil(sending.length / 2);
      return (
        (await this.deliver(sending.slice(0, half), hunt)) &&
        this.deliver(sending.slice(half), hunt)
      );
    }
    // Uma operação que o servidor só responde com 500 também sai, passado o limite: ela não segura a fila para sempre.
    const worn: PendingOperation[] = [];
    for (const operation of sending) {
      const status = results.find((result) => result.operationId === operation.id)?.status ?? 0;
      if (isServerErrorOfItsOwn(status) && (await this.worn(operation))) worn.push(operation);
    }
    const kept = await this.host.settle(sending, results);
    for (const operation of worn) await this.host.setAside(operation);
    return kept === worn.length;
  }

  /** Soma uma resposta 500 à operação; devolve se ela chegou ao limite (contagem e tempo juntos). */
  private async worn(operation: QueuedOperation): Promise<boolean> {
    const now = this.ports.now();
    const count = countServerError(operation, now);
    // `update`, e não `put`: a operação que outra aba já tirou da fila não volta.
    await this.db.operations.update(operation.seq!, { ...count });
    return reachedServerErrorLimits(count, DEFAULT_SERVER_ERROR_LIMITS, now);
  }
}
