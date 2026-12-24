import type {
  FinishIssueCode,
  SetIssue,
  SetType,
  SetValues,
} from '../../domain/session/session-model';
import type { LocalSession, LocalSet } from './session';

/** O que a tela entrega ao concluir uma série. Só o `exerciseId` é obrigatório; o resto assume o padrão. */
export interface SetDraft {
  readonly exerciseId: string;
  readonly setType?: SetType;
  readonly weightKg?: number | null;
  readonly reps?: number | null;
  readonly durationS?: number | null;
  readonly rir?: number | null;
  readonly rpe?: number | null;
  readonly note?: string;
  /** Padrão: agora. */
  readonly completedAt?: number;
}

/** O que a tela muda numa série já gravada; campo ausente mantém o que a série tinha. */
export type SetChanges = Partial<SetValues>;

/**
 * Resultado de iniciar o treino. `already-active`: este aparelho já tem um treino aberto (devolve-o). `open-elsewhere`:
 * outro aparelho tem um treino em andamento (pelo que este aparelho sabe da última leitura) e **só um aparelho treina
 * por vez**: nada foi aberto. `storage-full`: sem espaço para guardar o pedido, nada ficou gravado.
 */
export type StartResult =
  | { readonly status: 'started'; readonly session: LocalSession }
  | { readonly status: 'already-active'; readonly session: LocalSession }
  | { readonly status: 'open-elsewhere'; readonly session: LocalSession }
  | { readonly status: 'storage-full' };

/**
 * Resultado de uma escrita numa série. `invalid`: a série não passa nos limites ou na forma do exercício (`issues` diz
 * o campo). `exercise-not-found`: o exercício não existe neste aparelho. `no-active-session`: não há treino aberto.
 */
export type SetWriteResult =
  | { readonly status: 'saved'; readonly set: LocalSet }
  | { readonly status: 'invalid'; readonly issues: readonly SetIssue[] }
  | { readonly status: 'exercise-not-found' }
  | { readonly status: 'no-active-session' }
  | { readonly status: 'not-found' }
  | { readonly status: 'storage-full' };

/** Resultado de encerrar, apagar ou fechar um treino. */
export type SessionWriteResult =
  | { readonly status: 'saved'; readonly session: LocalSession }
  | { readonly status: 'invalid'; readonly issues: readonly FinishIssueCode[] }
  | { readonly status: 'no-active-session' }
  | { readonly status: 'not-found' }
  | { readonly status: 'storage-full' };

/**
 * Resultado de reenviar um treino. `queued`: o treino (e as séries dele) entraram na fila de novo, com chaves novas.
 * `not-found`: o treino não existe neste aparelho.
 */
export type ResendResult =
  | { readonly status: 'queued'; readonly requests: number }
  | { readonly status: 'not-found' }
  | { readonly status: 'storage-full' };

/** A última vez que o exercício foi feito: a sessão e as séries de trabalho dela, em ordem de execução. */
export interface LastPerformance {
  readonly sessionId: string;
  readonly finishedAt: number;
  readonly sets: readonly LocalSet[];
}
