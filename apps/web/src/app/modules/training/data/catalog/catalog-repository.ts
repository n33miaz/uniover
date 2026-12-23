import { Injectable, inject, signal } from '@angular/core';
import type { OfflineQueue } from '../../../../core/offline-queue/offline-queue';
import { musclesOfGroup } from '../../domain/taxonomy';
import { matchesTokens, searchTokens } from '../../domain/text-search';
import { existingRowsById } from '../sync/existing-rows';
import { mergeById } from '../sync/merge';
import { type UnsentRequest, commitAndQueue } from '../sync/unsent-writes';
import { TRAINING_DB } from '../training-db';
import { LocalExercise, resolveExercise } from './exercise';

export type CatalogSort = 'name' | 'recent';

/**
 * Linhas por leitura em lote. A tabela é lida em fatias por chave, cada uma numa transação só de leitura e curta: o
 * aparelho nunca segura uma transação aberta por muito tempo nem lê tudo de uma vez.
 */
export const READ_BATCH_SIZE = 500;

/** Filtros combinados (todos juntos, "e"). Campo ausente não filtra. */
export interface CatalogQuery {
  /** Texto livre: acha pelo nome, sem acento e sem caixa; várias palavras = todas precisam aparecer. */
  readonly text?: string;
  /** Id do grupo (`chest`, `back`...): vale o músculo principal do exercício. */
  readonly group?: string;
  /** Id do músculo principal. */
  readonly muscle?: string;
  readonly equipment?: string;
  /** `name` (padrão): alfabética · `recent`: o alterado há menos tempo primeiro. */
  readonly sort?: CatalogSort;
}

/**
 * Único ponto de acesso à tabela de exercícios. A tela lê daqui, sempre do banco local e sem rede, e nunca vê
 * lápide: o exercício apagado some das leituras, mas a linha continua guardada para o apagamento valer em todo
 * aparelho.
 *
 * Filtrar por músculo ou grupo olha só o músculo **principal** (é o que o índice cobre e o que o usuário espera ao
 * filtrar "peito"); o secundário aparece na ficha, não no filtro.
 */
@Injectable()
export class CatalogRepository {
  private readonly db = inject(TRAINING_DB);
  private readonly _revision = signal(0);

  /** Sobe a cada gravação neste aparelho; quem mostra a lista relê quando muda. */
  readonly revision = this._revision.asReadonly();

  async search(query: CatalogQuery = {}): Promise<LocalExercise[]> {
    const rows = await this.matching(query);
    return query.sort === 'recent' ? rows.sort(byRecent) : rows.sort(byName);
  }

  /** Quantos passam no filtro. */
  async count(query: CatalogQuery = {}): Promise<number> {
    if (!query.text?.trim() && !query.group && !query.muscle && !query.equipment) {
      // Linhas vivas têm deletedAt=null e não entram nesse índice do IndexedDB.
      // Contar as duas coleções evita ler e montar o catálogo inteiro só para mostrar o total.
      const [all, deleted] = await Promise.all([
        this.db.exercises.count(),
        this.db.exercises.orderBy('deletedAt').count(),
      ]);
      return all - deleted;
    }
    return (await this.matching(query)).length;
  }

  /** O exercício vivo, ou `undefined` se não existe ou foi apagado. */
  async get(id: string): Promise<LocalExercise | undefined> {
    const row = await this.db.exercises.get(id);
    return row !== undefined && row.deletedAt === null ? row : undefined;
  }

  /** Funde o que veio do servidor (ver `resolveExercise`). Nunca apaga linha por ausência. */
  async applyRemote(remote: readonly LocalExercise[]): Promise<void> {
    if (remote.length === 0) return;
    await this.db.transaction('rw', this.db.exercises, async () => {
      const local = await existingRowsById(this.db.exercises, remote);
      const writes = mergeById(local, remote, resolveExercise);
      if (writes.length > 0) await this.db.exercises.bulkPut(writes);
    });
    this.touch();
  }

  /**
   * Grava uma escrita feita neste aparelho (exercício próprio ou salto de carga) e enfileira o pedido dela. `false`: a
   * fila recusou por falta de espaço e a gravação local foi desfeita.
   */
  commitLocal(
    queue: OfflineQueue,
    written: LocalExercise,
    previous: LocalExercise | undefined,
    request: UnsentRequest,
  ): Promise<boolean> {
    return commitAndQueue<never>(this.db, queue, {
      tables: [this.db.exercises],
      requests: [request],
      apply: async () => void (await this.db.exercises.put(written)),
      revert: () => this.undoLocal(written, previous),
      changed: () => this.touch(),
    });
  }

  /**
   * Desfaz uma gravação local que a fila recusou. Só mexe se a linha ainda é a que foi gravada (nada mais a
   * alterou nesse meio tempo): volta ao estado anterior, ou remove a linha se ela nem existia.
   */
  private async undoLocal(
    written: LocalExercise,
    previous: LocalExercise | undefined,
  ): Promise<void> {
    const current = await this.db.exercises.get(written.id);
    if (!sameWrite(current, written)) return;
    if (previous) await this.db.exercises.put(previous);
    else await this.db.exercises.delete(written.id);
  }

  /** Lê a linha como está, lápide inclusa (quem escreve precisa do estado anterior exato). */
  readRaw(id: string): Promise<LocalExercise | undefined> {
    return this.db.exercises.get(id);
  }

  private touch(): void {
    this._revision.update((value) => value + 1);
  }

  /**
   * As linhas vivas que passam no filtro. A leitura é sempre em lote (`getAll`), nunca por cursor: o filtro roda em
   * memória, depois de a transação do banco já ter fechado. `Collection.filter()` do Dexie lê linha a linha com
   * `openCursor`, e cada `continue()` é uma ida e volta ao processo do banco. No WebKit do Playwright isso custou ~15 ms
   * por linha (316 linhas em 4,6 s contra 5 ms no `getAll`), e a lista ficava sem responder enquanto o pull gravava.
   */
  private async matching(query: CatalogQuery): Promise<LocalExercise[]> {
    const tokens = searchTokens(query.text ?? '');
    const groupMuscles = query.group ? musclesOfGroup(query.group) : null;
    const groupSet = groupMuscles ? new Set<string>(groupMuscles) : null;
    const table = this.db.exercises;

    // O índice é só atalho: escolhe o filtro mais seletivo disponível (uma leitura em lote do índice) e o resto confere
    // em memória. Sem filtro de índice, lê a tabela em fatias por chave.
    let source: LocalExercise[];
    if (query.equipment) source = await table.where('equipment').equals(query.equipment).toArray();
    else if (query.muscle)
      source = await table.where('primaryMuscles').equals(query.muscle).toArray();
    else source = await this.readAll();

    return source.filter(
      (row) =>
        row.deletedAt === null &&
        (!query.equipment || row.equipment === query.equipment) &&
        (!query.muscle || row.primaryMuscles.includes(query.muscle)) &&
        (!groupSet || row.primaryMuscles.some((muscle) => groupSet.has(muscle))) &&
        matchesTokens(row.nameKey, tokens),
    );
  }

  /** A tabela inteira em fatias de `READ_BATCH_SIZE` por chave primária, uma transação de leitura por fatia. */
  private async readAll(): Promise<LocalExercise[]> {
    const table = this.db.exercises;
    const all: LocalExercise[] = [];
    let last: string | null = null;
    for (;;) {
      const batch: LocalExercise[] = await (
        last === null ? table.toCollection() : table.where(':id').above(last)
      )
        .limit(READ_BATCH_SIZE)
        .toArray();
      all.push(...batch);
      if (batch.length < READ_BATCH_SIZE) return all;
      last = batch[batch.length - 1].id;
    }
  }
}

function sameWrite(current: LocalExercise | undefined, written: LocalExercise): boolean {
  return (
    current !== undefined &&
    current.clientUpdatedAt === written.clientUpdatedAt &&
    current.stepClientUpdatedAt === written.stepClientUpdatedAt &&
    current.deletedAt === written.deletedAt
  );
}

function byName(a: LocalExercise, b: LocalExercise): number {
  if (a.nameKey !== b.nameKey) return a.nameKey < b.nameKey ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function byRecent(a: LocalExercise, b: LocalExercise): number {
  const latest = (row: LocalExercise) =>
    Math.max(row.clientUpdatedAt, row.stepClientUpdatedAt ?? 0);
  return latest(b) - latest(a) || byName(a, b);
}
