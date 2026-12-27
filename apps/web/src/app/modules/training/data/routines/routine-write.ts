import type { LocalRoutine } from './routine';

/** Um item do que a tela entrega ao salvar; a ordem da lista é a ordem da rotina. Sem `id`, o item é novo. */
export interface RoutineDraftItem {
  readonly id?: string;
  readonly exerciseId: string;
  readonly targetSets: number;
  readonly repMin: number;
  readonly repMax: number;
  /** Descanso em segundos. */
  readonly restSeconds: number;
  /** Número do grupo de supersérie, ou `null`/ausente. Vira "sem supersérie" se ficar sozinho. */
  readonly supersetGroup?: number | null;
  readonly note?: string;
}

/**
 * O que a tela de editar rotina entrega. Sem `id`, cria; com o id de uma rotina viva, edita. Campo ausente mantém o que
 * a rotina já tinha (e, numa rotina nova, vale o padrão: ativa, no fim da sequência, sem anotação).
 */
export interface RoutineDraft {
  readonly id?: string;
  readonly name: string;
  readonly position?: number;
  readonly active?: boolean;
  readonly note?: string;
  readonly items: readonly RoutineDraftItem[];
}

/**
 * Resultado de uma escrita numa rotina. `storage-full`: o aparelho não tem espaço para guardar o pedido na fila, e
 * nada ficou gravado (a tela precisa avisar o usuário). `not-found`: a rotina (ou o item) não existe ou foi apagada.
 * `routine-full`: a rotina já tem o máximo de itens.
 */
export type RoutineWriteResult =
  | { readonly status: 'saved'; readonly routine: LocalRoutine }
  | { readonly status: 'storage-full' }
  | { readonly status: 'not-found' }
  | { readonly status: 'routine-full' };

/**
 * Resultado de criar rotinas a partir de um modelo pronto. `missing` diz quais exercícios do modelo não existem no
 * catálogo deste aparelho e ficaram de fora: nunca em silêncio. `no-exercises`: nenhum exercício do modelo foi
 * achado, então nada foi criado. `templates-unavailable`: nem a rede nem a cópia guardada entregaram os modelos.
 */
export type TemplateResult =
  | {
      readonly status: 'saved';
      readonly routines: readonly LocalRoutine[];
      readonly missing: readonly string[];
    }
  | { readonly status: 'no-exercises'; readonly missing: readonly string[] }
  | { readonly status: 'template-not-found' }
  | { readonly status: 'templates-unavailable' }
  | { readonly status: 'storage-full' };
