import type { LocalExercise } from '../data/catalog/exercise';
import type { LocalSet } from '../data/sessions/session';
import type { LastPerformance } from '../data/sessions/session-repository';
import type { LoadSuggestion } from '../domain/progress/suggest-load';
import { isWorkingSet } from '../domain/session/session-model';
import { type PriorSet, prefillFor } from '../domain/session/session-plan';
import type { LiveFocus } from './live-plan';
import type { SetFields } from './set-draft';

/** Duração com que a série de um exercício de tempo começa, sem histórico (a pessoa ajusta de 5 em 5 s). */
export const DEFAULT_DURATION_S = 30;

/** O que se sabe do exercício em foco antes de a série ser concluída: a última vez e a sugestão do dia. */
export interface FocusInfo {
  readonly exerciseId: string;
  readonly last: LastPerformance | null;
  readonly suggestion: LoadSuggestion;
}

export interface SetCardDefaults {
  readonly key: string;
  readonly fill: string;
  readonly exerciseId: string;
  readonly setCount: number;
  readonly fields: SetFields;
}

/**
 * O que o cartão da série começa preenchido: a mesma série da última vez e, a partir da segunda série do exercício no
 * treino, a série anterior (quem mudou a carga na primeira não quer voltar para a de antes). A `key` muda quando o
 * cartão precisa recomeçar: outro exercício, outra série, ou uma série acabou de ser gravada.
 *
 * `focusSets` são as séries do exercício em foco neste treino, na ordem em que foram feitas; `setCount` conta as de todos
 * os exercícios.
 */
export function setCardDefaults(
  focus: Pick<LiveFocus, 'exerciseId' | 'setNumber' | 'repMin'>,
  exercise: Pick<LocalExercise, 'recordType'>,
  info: FocusInfo | null,
  focusSets: readonly LocalSet[],
  setCount: number,
): SetCardDefaults {
  const infoReady = info?.exerciseId === focus.exerciseId;

  const mine = focusSets.filter((set) => isWorkingSet(set.setType));
  const own = mine.length > 0 ? mine[mine.length - 1] : null;
  let source: PriorSet | null = null;
  if (own !== null) source = own;
  else if (infoReady && info.last !== null) source = prefillFor(info.last.sets, focus.setNumber);

  return {
    key: `${focus.exerciseId}#${focus.setNumber}#${setCount}`,
    // De onde vem o preenchimento: muda quando o histórico chega ou a série copiada é corrigida (o cartão intocado
    // se preenche de novo) sem recomeçar um cartão em uso.
    fill: [
      infoReady ? (info.last?.sessionId ?? 'none') : 'wait',
      source?.weightKg,
      source?.reps,
      source?.durationS,
    ].join('|'),
    exerciseId: focus.exerciseId,
    setCount,
    fields: {
      weightKg: source?.weightKg ?? null,
      reps: source?.reps ?? (exercise.recordType === 'time' ? null : focus.repMin),
      durationS: source?.durationS ?? (exercise.recordType === 'time' ? DEFAULT_DURATION_S : null),
      rpe: null,
      warmup: false,
      note: '',
    },
  };
}
