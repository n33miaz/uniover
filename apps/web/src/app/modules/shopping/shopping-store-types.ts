import type { AutoRetry } from '../../core/connectivity/auto-retry';
import type { LockResult } from '../../core/offline-queue/queue-ports';
import type { Change, PendingOperation } from './shopping-model';

export interface OperationResult {
  readonly operationId: string;
  readonly status: number;
  /** Na recusa, o tipo do problema (o mesmo que a rota daria). */
  readonly type?: string | null;
  /** Na recusa por já haver compra aberta no grupo, qual é ela. */
  readonly openPurchaseId?: string | null;
  /**
   * O registro em que a operação assentou. Difere do id enviado quando o grupo já tinha aquele registro (outro aparelho
   * criou o mesmo produto, item ou linha) e os dois foram juntados.
   */
  readonly entityId?: string | null;
}

/**
 * O que a tela precisa contar à pessoa sobre o último envio. `refused`: o servidor não aceitou uma mudança e ela foi
 * desfeita. `merged`: o grupo já tinha uma compra aberta, e o que foi marcado aqui passou para ela. `joined`: algo criado
 * aqui já existia no grupo e os dois viraram um só (nada se perdeu).
 */
export type SyncNotice = 'refused' | 'merged' | 'joined';

export interface ChangesPage {
  readonly groupId: string;
  readonly items: readonly Change[];
  readonly nextCursor: number;
  readonly hasMore: boolean;
}

/** A conversa com o servidor. O teste troca por uma versão em memória. */
export interface ShoppingTransport {
  send(operations: readonly PendingOperation[]): Promise<readonly OperationResult[]>;
  changes(after: number): Promise<ChangesPage>;
  /** O preço pago da última vez por um produto, ou `null` se ele nunca foi comprado. */
  lastPrice(productId: string): Promise<number | null>;
}

export interface StorePorts {
  /** O aparelho tem rede? */
  online(): boolean;
  /** A sessão em mãos é da conta dona deste banco? Sem isso nada é enviado. */
  canSend(): boolean;
  now(): number;
  newId(): string;
  /** Refaz sozinha o envio que falhou; enquanto ela pede silêncio, a tela segue como estava. Sem ela, toda falha conta. */
  readonly retry?: Pick<AutoRetry, 'failed' | 'silent' | 'stop' | 'close'>;
  /** Uma aba por vez envia a fila; `ran: false` quando é outra que está enviando. */
  lock?<T>(task: () => Promise<T>): Promise<LockResult<T>>;
}

/**
 * `synced`: nada a enviar. `pending`: enviando agora. `offline`: sem rede, a fila espera. `attention`: há rede, mas o
 * envio não foi (servidor acordando, sessão a confirmar); a próxima tentativa sai sozinha ou pelo toque da pessoa.
 */
export type SyncState = 'synced' | 'pending' | 'offline' | 'attention';
