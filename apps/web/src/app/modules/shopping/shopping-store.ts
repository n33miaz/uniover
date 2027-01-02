import { signal } from '@angular/core';
import { networkProblem } from '../../core/auth/api-problem';
import type { ShoppingDb, StoredEntity } from './shopping-db';
import {
  applyChanges,
  applyOperation,
  emptySnapshot,
  isEntityType,
  project,
  withEntity,
  type OperationKind,
  type PendingOperation,
  type Snapshot,
} from './shopping-model';
import {
  PURCHASE_ALREADY_OPEN,
  alignLines,
  classifyResult,
  settleQueue,
  withIds,
} from './shopping-reconcile';
import { ShoppingDelivery } from './shopping-delivery';
import { GroupOthers } from './shopping-store-others';
import type {
  OperationResult,
  ShoppingTransport,
  StorePorts,
  SyncNotice,
  SyncState,
} from './shopping-store-types';

export type {
  ChangesPage,
  OperationResult,
  ShoppingTransport,
  StorePorts,
  SyncNotice,
  SyncState,
} from './shopping-store-types';

export { BATCH_SIZE } from './shopping-delivery';

/** O status com que uma operação posta de lado sai da fila: o de uma recusa do servidor (ver `classifyResult`). */
const SET_ASIDE = 422;

/**
 * Compras de uma conta neste aparelho. Toda escrita é gravada na fila (IndexedDB) ANTES de aparecer na tela e de
 * qualquer tentativa de envio: fechar o app no meio não perde nada. O envio sai em lotes, na ordem de gravação; cada
 * operação leva o próprio UUID, então reenviar depois de uma resposta perdida não a aplica de novo. Só sai da fila o
 * que o servidor aplicou ou recusou de vez; depois do envio o feed traz o que vale, e é ele que resolve um conflito.
 * As tentativas saem ao gravar, ao abrir a tela, quando a rede volta e quando a tela reaparece; com outra pessoa no grupo
 * (`shared`) e a tela à vista, quem a hospeda (`ShoppingSession`) também consulta o feed a cada poucos segundos.
 */
export class ShoppingStore {
  /** O que a tela mostra: o retrato do servidor com as escritas pendentes por cima. */
  readonly snapshot = signal<Snapshot>(emptySnapshot());
  readonly pendingCount = signal(0);
  /**
   * A compra que o aparelho abriu e o servidor ainda não confirmou (ou `null`). Dá para marcar e pôr preço nela sem
   * sinal: quando o servidor responde, o que foi marcado vai para as linhas que ele criou (ver `alignLines`).
   */
  readonly unconfirmedPurchase = signal<string | null>(null);
  /** O recado do último envio, até a pessoa fazer outra mudança ou dispensá-lo. */
  readonly notice = signal<SyncNotice | null>(null);
  readonly state = signal<SyncState>('synced');
  /** O banco do aparelho já foi lido (a tela pode mostrar a lista, mesmo sem rede). */
  readonly ready = signal(false);
  /**
   * The list on the screen came from the server, now or in an earlier opening: only then does it being empty mean
   * something. `state` starts as `'synced'` before any answer.
   */
  readonly heard = signal(false);
  private readonly others = new GroupOthers();
  /** Há outra pessoa neste grupo (alguém que pode estar mexendo na lista agora). */
  readonly shared = this.others.shared;
  /**
   * Conta cada mudança vista aqui: uma escrita da pessoa ou algo novo no feed. É o que diz a quem consulta o feed que a
   * lista está em uso (ver `LiveWatch`); a consulta que volta vazia não conta.
   */
  readonly activity = signal(0);

  private server = emptySnapshot();
  private pending: PendingOperation[] = [];
  private cursor = 0;
  private groupId: string | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private closed = false;
  /** The changes of the person that are being written now (see `writing`). */
  private writes = 0;
  private readonly delivery: ShoppingDelivery;

  constructor(
    private readonly db: ShoppingDb,
    private readonly transport: ShoppingTransport,
    private readonly ports: StorePorts,
  ) {
    this.delivery = new ShoppingDelivery(db, transport, ports, {
      guard: () => this.guard(),
      nameGroup: () => this.nameGroup(),
      hasNewLines: (batch) => this.hasNewLines(batch),
      pull: () => this.pull(),
      settle: (sending, results) => this.settle(sending, results),
      setAside: (operation) => this.setAside(operation),
    });
  }

  /** Lê o que ficou no aparelho: o retrato, o cursor e a fila (inclusive o que não foi enviado antes de o app fechar). */
  async load(): Promise<void> {
    const [entities, operations, cursor, groupId, others] = await Promise.all([
      this.db.entities.toArray(),
      this.db.operations.orderBy('seq').toArray(),
      this.db.meta.get('cursor'),
      this.db.meta.get('groupId'),
      this.db.meta.get('others'),
    ]);
    let server = emptySnapshot();
    for (const row of entities) {
      if (isEntityType(row.type)) server = withEntity(server, row.type, row.payload);
    }
    this.server = server;
    this.pending = operations;
    this.cursor = typeof cursor?.value === 'number' ? cursor.value : 0;
    this.groupId = typeof groupId?.value === 'string' ? groupId.value : null;
    this.others.load(others, this.cursor);
    this.publish();
    // A list reset halfway also has a group, so only the cursor tells that something of the server is here.
    this.heard.set(this.cursor > 0);
    if (this.pending.length > 0) this.state.set(this.ports.online() ? 'pending' : 'offline');
    this.ready.set(true);
  }

  /**
   * Guarda uma escrita no aparelho e a mostra na tela; o envio é tentado em seguida, sem a tela esperar por ele. Apagar
   * algo que nasceu aqui e ainda não saiu do aparelho só tira da fila o que foi feito com ele (ver `dropUnsent`).
   */
  enqueue(
    kind: OperationKind,
    entityId: string,
    body: Readonly<Record<string, unknown>>,
    purchaseId?: string,
    options: { readonly keepUnsent?: boolean } = {},
  ): Promise<void> {
    return this.writing(() => this.save(kind, entityId, body, purchaseId, options));
  }

  /**
   * Runs one change of the person, which may take several writes: a `close` that comes in the middle waits for the last of
   * them, so no change stays halfway.
   */
  async writing<T>(change: () => Promise<T>): Promise<T> {
    this.writes++;
    try {
      return await change();
    } finally {
      this.writes--;
      if (this.closed) this.closeDb();
    }
  }

  private async save(
    kind: OperationKind,
    entityId: string,
    body: Readonly<Record<string, unknown>>,
    purchaseId: string | undefined,
    options: { readonly keepUnsent?: boolean },
  ): Promise<void> {
    this.activity.update((count) => count + 1);
    // `keepUnsent`: o servidor precisa saber do registro apagado, então a criação não sai da fila junto com o "apagar".
    const droppable = body['deleted'] === true && !options.keepUnsent;
    if (droppable && (await this.dropUnsent(kind, entityId))) {
      this.notice.set(null);
      this.publish();
      void this.sync();
      return;
    }
    const operation: PendingOperation = {
      id: this.ports.newId(),
      kind,
      entityId,
      body,
      createdAt: this.ports.now(),
      ...(this.groupId ? { groupId: this.groupId } : {}),
      ...(purchaseId ? { purchaseId } : {}),
    };
    // Entra na memória já, e na tela só depois de gravada: um envio em curso que acerte as linhas da fila neste meio
    // tempo (ver `align`) acerta esta também, em vez de ela reaparecer com o id antigo.
    this.pending = [...this.pending, operation];
    let seq: number;
    try {
      seq = await this.db.operations.add(operation);
    } catch (error) {
      this.pending = this.pending.filter((candidate) => candidate.id !== operation.id);
      throw error;
    }
    this.pending = this.pending.map((candidate) =>
      candidate.id === operation.id ? { ...candidate, seq } : candidate,
    );
    this.notice.set(null);
    this.publish();
    void this.sync();
  }

  /**
   * Apagar o que foi criado aqui e o servidor nunca recebeu: a criação e o que veio depois dela saem da fila, e o
   * "apagar" nem entra. Enviados, o servidor podia juntar a criação a um registro igual do grupo e o "apagar" chegaria
   * por um id que não é mais de ninguém daqui. Só vale se nada da fila já saiu do aparelho (sem resposta não se sabe
   * se o servidor aplicou) e se nenhuma outra escrita depende do registro (o item de um produto, por exemplo). O resto
   * da fila fica na mesma ordem: só há remoção.
   */
  private async dropUnsent(kind: OperationKind, entityId: string): Promise<boolean> {
    if (!this.unknownToServer(kind, entityId)) return false;
    const dropped = await this.db.transaction('rw', this.db.operations, async () => {
      const stored = await this.db.operations.orderBy('seq').toArray();
      const mine = stored.filter(
        (operation) => operation.kind === kind && operation.entityId === entityId,
      );
      const ids = new Set(mine.map((operation) => operation.id));
      // Uma escrita deste registro que ainda está sendo gravada existe só na memória: na dúvida, nada é descartado.
      const unsaved = this.pending.some(
        (operation) =>
          operation.kind === kind && operation.entityId === entityId && !ids.has(operation.id),
      );
      const needed = stored.some(
        (operation) => !ids.has(operation.id) && operation.body['productId'] === entityId,
      );
      if (mine.length === 0 || unsaved || needed || mine.some((operation) => operation.sent)) {
        return null;
      }
      await this.db.operations.bulkDelete(mine.map((operation) => operation.seq!));
      return ids;
    });
    if (!dropped) return false;
    this.pending = this.pending.filter((operation) => !dropped.has(operation.id));
    return true;
  }

  private unknownToServer(kind: OperationKind, entityId: string): boolean {
    switch (kind) {
      case 'product':
        return !this.server.products.has(entityId);
      case 'listItem':
        return !this.server.listItems.has(entityId);
      case 'purchaseItem':
        return !this.server.purchaseItems.has(entityId);
      default:
        return false;
    }
  }

  /**
   * Takes to the screen what another opening of this database wrote to the queue after this one read it: a change that
   * was still being saved when that one closed.
   */
  async takeWritten(): Promise<void> {
    if (this.closed) return;
    const gone = new Set(this.pending.filter(({ seq }) => seq !== undefined).map(({ id }) => id));
    await this.writing(async () => {
      const stored = await this.db.operations.orderBy('seq').toArray();
      for (const { id } of stored) gone.delete(id);
      const known = new Set(this.pending.map(({ id }) => id));
      this.pending = [
        ...this.pending.filter(({ id }) => !gone.has(id)),
        ...stored.filter(({ id }) => !known.has(id)),
      ].sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity));
    });
    this.publish();
    void this.sync();
  }

  /** Envia a fila e traz o feed. Uma execução por vez; um pedido que chega durante outra roda logo depois dela. */
  sync(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.run().finally(() => {
      this.running = null;
      if (this.again && !this.closed) {
        this.again = false;
        void this.sync();
      }
    });
    return this.running;
  }

  /** Espera a sincronização em curso terminar, inclusive a que ficou marcada para rodar logo depois dela. */
  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  /**
   * Para de enviar e fecha o banco (troca de conta, saída da tela). A fila fica intacta no aparelho: o banco só fecha
   * depois das escritas em curso (ver `writing`).
   */
  close(): void {
    this.closed = true;
    this.ports.retry?.close();
    this.closeDb();
  }

  private closeDb(): void {
    if (this.writes === 0) this.db.close();
  }

  private async run(): Promise<void> {
    const { retry, lock } = this.ports;
    if (!this.ports.online()) {
      retry?.stop();
      this.state.set('offline');
      return;
    }
    if (!this.ports.canSend()) {
      this.state.set(this.pending.length > 0 ? 'attention' : 'synced');
      return;
    }
    if (this.pending.length > 0) this.state.set('pending');
    try {
      const turn = lock
        ? await lock(() => this.delivery.flush())
        : { ran: true, value: await this.delivery.flush() };
      await this.pull();
      if (this.closed) return;
      // Outra aba está enviando, e o que é daqui ainda não saiu: confere de novo daqui a pouco.
      if (!turn.ran && this.pending.length > 0) throw networkProblem();
      retry?.stop();
      const sent = !turn.ran || turn.value;
      this.state.set(sent && this.pending.length === 0 ? 'synced' : 'attention');
    } catch (error) {
      if (this.closed) return;
      const online = this.ports.online();
      if (online && (retry?.failed(error) || retry?.silent)) return;
      this.state.set(online ? 'attention' : 'offline');
    }
  }

  /**
   * Writes with no group (made before the first read of the feed, or by a version that did not say it) are for the list this
   * device has: they get its group before the feed can bring another one. A device that has none yet asks which one is open.
   */
  private async nameGroup(): Promise<void> {
    if (this.groupId === null) await this.pull();
    const groupId = this.groupId!;
    const named = (operation: PendingOperation): PendingOperation =>
      operation.groupId ? operation : { ...operation, groupId };
    await this.db.operations.toCollection().modify((operation, stored) => {
      stored.value = named(operation);
    });
    this.pending = this.pending.map(named);
  }

  /** Acerta a fila com a resposta do servidor. Devolve quantas operações ficaram para a próxima tentativa. */
  private async settle(
    sending: readonly PendingOperation[],
    results: readonly OperationResult[],
  ): Promise<number> {
    const byId = new Map(results.map((result) => [result.operationId, result]));
    // Sem desfecho na resposta, a operação fica: só sai da fila o que o servidor disse ter aplicado ou recusado.
    const settled = sending.filter(
      (operation) => classifyResult(byId.get(operation.id)?.status ?? 0) !== 'retry',
    );
    let adopt: { readonly from: string; readonly to: string } | null = null;
    let notice: SyncNotice | null = null;
    // O que foi criado aqui e o grupo já tinha: o servidor juntou os dois e disse qual registro vale.
    const ids = new Map<string, string>();
    for (const operation of settled) {
      const result = byId.get(operation.id)!;
      if (classifyResult(result.status) !== 'refused') {
        if (result.entityId && result.entityId !== operation.entityId) {
          ids.set(operation.entityId, result.entityId);
        }
        // Aplicada: o retrato já a mostra, sem esperar o feed. Senão, entre sair da fila e o feed chegar, o que a
        // pessoa acabou de fazer sumiria da tela por um instante (e um campo em uso seria refeito, vazio). Ela entra
        // com os ids que valem: com o id daqui, o registro juntado apareceria duas vezes.
        // The one of a list that is not the open one is not of this picture.
        if (!operation.groupId || operation.groupId === this.groupId) {
          this.server = applyOperation(this.server, withIds(operation, ids));
        }
        continue;
      }
      const open = result.openPurchaseId;
      if (
        operation.kind === 'openPurchase' &&
        open &&
        result.type?.endsWith(PURCHASE_ALREADY_OPEN)
      ) {
        // O grupo já tinha uma compra aberta: vale a do servidor, e o que foi marcado aqui passa para ela.
        adopt = { from: operation.entityId, to: open };
      } else {
        notice = 'refused';
      }
    }

    // A fila gravada e a da memória são acertadas cada uma pelo que tem: uma escrita que ainda está sendo gravada
    // existe só na memória, e não pode voltar ao banco por aqui.
    const gone = new Set(settled.map((operation) => operation.id));
    const purchase = adopt;
    await this.db.transaction('rw', this.db.operations, async () => {
      await this.db.operations.bulkDelete(settled.map((operation) => operation.seq!));
      if (!purchase && ids.size === 0) return;
      const stored = await this.db.operations.orderBy('seq').toArray();
      const saved = settleQueue(stored, ids, purchase);
      await this.db.operations.bulkDelete(saved.dropped.map((operation) => operation.seq!));
      await this.db.operations.bulkPut([...saved.changed]);
    });
    const waiting = settleQueue(
      this.pending.filter((operation) => !gone.has(operation.id)),
      ids,
      purchase,
    );
    for (const operation of waiting.dropped) gone.add(operation.id);
    const moved = new Map(waiting.changed.map((operation) => [operation.id, operation]));
    // Só há o que contar se algo mudou de compra: a abertura repetida da própria compra não é notícia.
    if (purchase && (moved.size > 0 || waiting.dropped.length > 0)) notice ??= 'merged';
    if (ids.size > 0) notice ??= 'joined';
    this.pending = this.pending
      .filter((operation) => !gone.has(operation.id))
      .map((operation) => moved.get(operation.id) ?? operation);
    if (notice) this.notice.set(notice);
    this.publish();
    return sending.length - settled.length;
  }

  /**
   * Põe de lado uma operação que o servidor não aceita: ela sai da fila como uma recusa dele (a tela a desfaz e avisa, e a
   * pessoa dispensa o aviso). Se ela criava o registro, o que ainda espera e depende dele (o mesmo registro, o item do
   * produto) sai junto, do mesmo jeito: não é enviado como se a criação tivesse dado certo.
   */
  private async setAside(operation: PendingOperation): Promise<void> {
    let aside = [operation];
    if (this.unknownToServer(operation.kind, operation.entityId)) {
      const stored = await this.db.operations.orderBy('seq').toArray();
      aside = stored.filter(
        (candidate) =>
          candidate.seq! >= operation.seq! &&
          ((candidate.kind === operation.kind && candidate.entityId === operation.entityId) ||
            candidate.body['productId'] === operation.entityId),
      );
    }
    await this.settle(
      aside,
      aside.map((candidate) => ({ operationId: candidate.id, status: SET_ASIDE })),
    );
  }

  /** Antes de cada pedido: a sessão em mãos ainda é da conta dona deste banco? Senão o envio para ali e a fila espera. */
  private guard(): void {
    if (this.closed) throw new Error('Estas Compras já foram fechadas.');
    if (!this.ports.canSend()) throw new Error('A sessão em mãos não é desta conta.');
  }

  /** O lote leva uma linha de compra que o servidor ainda não conhece? (A abertura, se houver, é a última do lote.) */
  private hasNewLines(batch: readonly PendingOperation[]): boolean {
    return batch.some(
      (operation) =>
        operation.kind === 'purchaseItem' && !this.server.purchaseItems.has(operation.entityId),
    );
  }

  /**
   * Põe as linhas criadas aqui sobre as que o servidor tem (ver `alignLines`). Vale o que está gravado no banco; a
   * memória acompanha pelo id da operação, inclusive a escrita que ainda está sendo gravada. O que já estava gravado e não
   * está mais no banco foi enviado por outra aba, e sai daqui também.
   */
  private async align(): Promise<void> {
    const gone = new Set(this.pending.filter(({ seq }) => seq !== undefined).map(({ id }) => id));
    const changed = await this.db.transaction('rw', this.db.operations, async () => {
      const stored = await this.db.operations.orderBy('seq').toArray();
      for (const { id } of stored) gone.delete(id);
      const lines = alignLines(this.server, stored);
      await this.db.operations.bulkPut([...lines]);
      return lines;
    });
    this.pending = this.pending.filter(({ id }) => !gone.has(id));
    const line = new Map(
      alignLines(this.server, this.pending).map((operation) => [operation.id, operation.entityId]),
    );
    for (const operation of changed) line.set(operation.id, operation.entityId);
    if (line.size === 0) return;
    this.pending = this.pending.map((operation) => {
      const entityId = line.get(operation.id);
      return entityId ? { ...operation, entityId } : operation;
    });
  }

  /** Traz o feed depois do cursor. O retrato e o cursor são gravados juntos: ou os dois avançam, ou nenhum. */
  private async pull(): Promise<void> {
    this.guard();
    if (this.others.unknown) {
      await this.others.recall(
        (after) => this.transport.changes(after),
        (value) => this.db.meta.put({ key: 'others', value }),
      );
    }
    for (;;) {
      this.guard();
      const page = await this.transport.changes(this.cursor);
      if (this.groupId !== null && page.groupId !== this.groupId && this.cursor > 0) {
        // A pessoa trocou de grupo (entrou em outro, saiu, foi retirada): nada do grupo anterior continua na tela, e
        // o cursor dele não vale no novo. Recomeça do zero.
        await this.reset(page.groupId);
        continue;
      }

      const rows: StoredEntity[] = [];
      for (const change of page.items) {
        if (
          isEntityType(change.entityType) &&
          change.payload &&
          typeof change.payload === 'object'
        ) {
          rows.push({
            type: change.entityType,
            id: change.entityId,
            payload: { ...(change.payload as StoredEntity['payload']), id: change.entityId },
          });
        }
      }
      if (page.items.length > 0) this.activity.update((count) => count + 1);
      const others = this.others.after(page.items);
      await this.db.transaction('rw', this.db.entities, this.db.meta, async () => {
        await this.db.entities.bulkPut(rows);
        await this.db.meta.bulkPut([
          { key: 'cursor', value: page.nextCursor },
          { key: 'groupId', value: page.groupId },
          { key: 'others', value: JSON.stringify([...others]) },
        ]);
      });
      this.others.keep(others);
      this.server = applyChanges(this.server, page.items);
      this.cursor = page.nextCursor;
      this.groupId = page.groupId;
      // Antes de a tela ver o retrato novo: senão o mesmo produto apareceria em duas linhas por um instante.
      if (!page.hasMore) await this.align();
      this.publish();
      if (!page.hasMore) {
        this.heard.set(true);
        return;
      }
    }
  }

  private async reset(groupId: string): Promise<void> {
    await this.db.transaction('rw', this.db.entities, this.db.meta, async () => {
      await this.db.entities.clear();
      await this.db.meta.bulkPut([
        { key: 'cursor', value: 0 },
        { key: 'groupId', value: groupId },
        { key: 'others', value: '[]' },
      ]);
    });
    this.others.reset();
    this.server = emptySnapshot();
    this.cursor = 0;
    this.groupId = groupId;
    this.heard.set(false);
    this.publish();
  }

  private publish(): void {
    // What waits for another list is not of this one: it stays in the queue until the server answers, out of the screen.
    const here = this.pending.filter(
      ({ groupId }) => !groupId || !this.groupId || groupId === this.groupId,
    );
    this.snapshot.set(project(this.server, here));
    this.pendingCount.set(this.pending.length);
    this.unconfirmedPurchase.set(
      here.find((operation) => operation.kind === 'openPurchase')?.entityId ?? null,
    );
  }
}
